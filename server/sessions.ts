import type { State, Settings, Model } from './types.js'
import type { Host, HostEvent, Session, Services, Workspace } from './host.js'
import { mkdir, realpath } from 'node:fs/promises'
import { basename } from 'node:path'
import { BridgeError, hostCall } from './diagnostics.js'

// DSH records built-in reminders and plugin context as user messages.
const contextKinds = new Set(['agent-instructions', 'runtime-context', 'skill-catalog', 'time-context'])
export const requestIdOf = (event: HostEvent) => event.data?.source?.rpcId ?? event.data?.requestId ?? event.data?.message?.source?.rpcId
export function isHostContext(event: HostEvent) {
  if (event.type !== 'user/message' || requestIdOf(event) != null) return false
  const source = event.data?.source
  const kind = source?.kind
  if (kind && contextKinds.has(kind)) return true
  // Plugins label injected context `plugin:<name>` (or legacy `plugin`) without a speaker.
  if (typeof kind === 'string' && (kind === 'plugin' || kind.startsWith('plugin:')) && source?.speaker?.role !== 'user') return true
  // Only a named, non-user source can opt in. Never infer context from message text.
  return typeof kind === 'string' && kind.trim() !== '' && kind !== 'user' && source?.speaker?.role === 'none'
}

export function lastTurn(ctx: Host, sessionId: string) {
  const session = ctx.get('sessions')?.get?.(sessionId)
  if (session === undefined || session === null) return 0
  let turn = 0
  for (const event of session.snapshotEvents()) {
    if (event.type === 'turn/start' && Number(event.data?.turn) > turn) turn = Number(event.data.turn)
  }
  return turn
}

/**
 * Resolve when the session finishes the turn that this dispatch starts.
 * Subscribes before the prompt so a fast turn cannot be missed.
 * @param ctx - Host context.
 * @param sessionId - session to watch.
 * @param afterTurn - ignore turns at or below this number.
 * @param timeoutMs - bounded wait.
 * @returns the `turn/end` payload, or undefined on timeout.
 */

export function waitForTurnEnd(ctx: Host, sessionId: string, afterTurn: number, timeoutMs: number, signal?: AbortSignal) {
  type End = (HostEvent['data'] & { seq: number; question?: false }) | { question: true } | undefined
  return new Promise<End>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout
    let off = () => {}
    const abort = () => finish(undefined)
    const finish = (value: End) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      off()
      signal?.removeEventListener('abort', abort)
      resolve(value)
    }
    off = ctx.on('session/event', (session, event) => {
      if (session?.id !== sessionId) return
      if (event?.type === 'tool/call' && event.data?.name === 'ask_user_question') return finish({ question: true })
      if (event?.type !== 'turn/end') return
      if (Number(event.data?.turn) <= afterTurn) return
      finish({ ...event.data, seq: event.seq ?? session.seq })
    }) ?? (() => {})
    if (settled) return off()
    timer = setTimeout(() => finish(undefined), Math.max(1000, timeoutMs))
    if (signal?.aborted) finish(undefined)
    else signal?.addEventListener('abort', abort, { once: true })
  })
}

/**
 * Collect assistant text produced after a sequence number.
 * @param ctx - Host context.
 * @param sessionId - session to read.
 * @param sinceSeq - only count messages after this sequence.
 * @param settings - resolved settings.
 * @returns the joined text and whether it was trimmed.
 */

export function collectAssistant(ctx: Host, sessionId: string, sinceSeq: number, settings: Settings, windows?: number[][]) {
  const session = ctx.get('sessions')?.get?.(sessionId)
  if (session === undefined || session === null) return { text: '', truncated: false }
  const texts = []
  const events = session.snapshotEvents()
  const offset = events[0]?.seq === 0 ? 1 : 0
  for (const event of events) {
    if (Number(event.seq) + offset <= sinceSeq) continue
    if (windows && !windows.some(([start, end]) => event.seq > start && event.seq <= end)) continue
    if (event.type !== 'assistant/message') continue
    const blocks = Array.isArray(event.data?.message?.content) ? event.data.message.content : []
    const value = blocks
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (value !== '') texts.push(value)
  }
  const joined = texts.join('\n\n')
  return {
    text: joined.length > settings.maxResultChars ? joined.slice(-settings.maxResultChars) : joined,
    truncated: joined.length > settings.maxResultChars,
  }
}


export function firstDeliveredMessageSeq(ctx: Host, sessionId: string, sinceSeq: number) {
  const session = ctx.get('sessions')?.get?.(sessionId)
  if (session === undefined || session === null) return sinceSeq
  for (const event of session.snapshotEvents()) {
    if (Number(event.seq) <= sinceSeq) continue
    if (event.type !== 'user/message' || isHostContext(event)) continue
    return Number(event.seq)
  }
  return sinceSeq
}

/**
 * Start the bridge.
 * @param ctx - Host context.
 * @param config - row configuration from the bundle patch.
 */

export function parseModelSpec(ctx: Host, spec: string) {
  const raw = String(spec).trim()
  if (raw === '') throw new Error('model must not be empty')
  if (raw.startsWith('/') || raw.endsWith('/') || raw.includes('//')) {
    throw new Error(`model must look like "provider/model", got ${JSON.stringify(spec)}`)
  }
  const slash = raw.indexOf('/')
  if (slash > 0) {
    const provider = raw.slice(0, slash).trim()
    const model = raw.slice(slash + 1).trim()
    if (provider === '' || model === '') throw new Error(`model must look like "provider/model", got ${JSON.stringify(spec)}`)
    return { provider, model }
  }
  const current = ctx.get('agentDefaultModel')?.currentSelection?.()
  const provider = typeof current?.provider === 'string' ? current.provider : ''
  if (provider === '') throw new Error('model without a provider needs a default selection; pass "provider/model"')
  return { provider, model: raw }
}

/**
 * Enable Team mode on a worker's root session before its first prompt.
 * The selection is saved as `team/mode` and takes effect immediately; descendants
 * inherit the live root's mode, so a worker's teammates see the task board too.
 * @param ctx - Host context.
 * @param sessionId - root session that receives the selection.
 * @returns fulfillment after the selection flushes.
 */

export async function enableTeamMode(ctx: Host, sessionId: string) {
  const team = ctx.get('agentTeams')
  if (team === undefined || team === null || typeof team.setEnabled !== 'function') {
    throw new Error('Team mode is unavailable: this Host does not compose the agentTeams service')
  }
  const agent = ctx.get('agents')?.get?.(sessionId)
  if (agent === undefined || agent === null) {
    throw new Error('Team mode needs a live root session; the worker has no running Agent yet')
  }
  try {
    await team.setEnabled(agent, true)
  } catch {
    throw new BridgeError('hostTeam')
  }
}

// Resolve before creating a session. Never retain the provider's call config.
export async function prepareModel(ctx: Host, spec: string, reasoningEffort?: string) {
  const { provider, model } = parseModelSpec(ctx, spec)
  const selected = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
  const llm = ctx.get('llm')
  const known = await hostCall(async () => llm?.isModelInCatalog
    ? await llm.isModelInCatalog(provider, model)
    : !llm?.listModels || (await llm.listModels(provider)).some(entry => entry.id === model), 'hostModel')
  if (!known) throw new Error('Model unavailable: ' + provider + '/' + model)
  const resolved = await hostCall(() => llm?.resolveCallConfig?.(selected), 'hostModel')
  const effective = resolved ? {
    provider: resolved.provider, model: resolved.model,
    ...(resolved.reasoningEffort && { reasoningEffort: resolved.reasoningEffort }),
  } : selected
  return { selected, effective }
}

// DSH exposes archival, not deletion. Never archive forks, existing sessions,
// or any session after prompt admission was attempted.
export async function archiveUnused(ctx: Host, sessionId?: string) {
  if (!sessionId) return
  try {
    const registry = ctx.get('workspaceRegistry')
    if (typeof registry?.archiveSession !== 'function') return
    const listing = await ctx.get('sessionController')?.list?.({}, undefined)
    const item = (Array.isArray(listing) ? listing : listing?.items)?.find?.(s => s.sessionId === sessionId)
    if (!item?.blank || item.running) return
    const session = ctx.get('sessions')?.get?.(sessionId)
    if (!session || ctx.get('agents')?.get?.(sessionId)?.status === 'running') return
    if (session.snapshotEvents().some(e => ['user/message', 'assistant/message', 'turn/start', 'tool/call'].includes(e.type))) return
    await registry.archiveSession(sessionId)
  } catch {
    ctx.logger?.warn?.('subagent-bridge: could not archive unused worker ' + sessionId)
  }
}

// The desktop controller also persists the user's default. Apply the selection
// only to the worker, including on older hosts.
export async function applyModelSpec(ctx: Host, sessionId: string, spec: string, reasoningEffort?: string, prepared?: { selected: Model; effective: Model }) {
  if (typeof spec !== 'string' || spec.trim() === '') return undefined
  const { selected, effective } = prepared ?? await prepareModel(ctx, spec, reasoningEffort)
  try {
    const service = ctx.get('sessionController')
    const agent = ctx.get('agents')?.get?.(sessionId) ?? (await service?.resolveAgent?.(sessionId))?.agent
    const controller = service?.agents
    if (agent) {
      const serialize = (select: () => Promise<Model>) =>
        controller?.serializeImageAdmission ? controller.serializeImageAdmission(agent, select) : select()
      const local = agent.model
      if (typeof local?.select === 'function') {
        const select = local.select.bind(local)
        return await serialize(async () => {
          await select(selected)
          return selected
        })
      }
      // 0.2 records both an event and an in-memory selection for assembly.
      if (typeof controller?.selectForNextRequest === 'function') {
        const select = controller.selectForNextRequest.bind(controller)
        return await serialize(async () => {
          await select(agent, effective)
          return effective
        })
      }
    }
    if (!service) throw new Error('session controller is unavailable')
    if (typeof service.selectModel !== 'function') throw new Error('this Host does not expose selectModel; update DeepSeek Harness')
    if (ctx.get('agentDefaultModel')?.saveSelection) throw new Error('No session-local model selector for this worker')
    // Older controllers without default persistence only change this session.
    return (await service.selectModel({ sessionId, ...selected }))?.selected ?? selected
  } catch {
    throw new BridgeError('hostModel')
  }
}

/**
 * Translate the `workspace` argument into attach options.
 * - absent / `false` → never create, only reuse an existing project for the directory
 * - `true` → create a project titled after the directory when none owns it
 * - a string → same, with that title
 * @param workspace - raw argument from the tool call.
 * @returns options for {@link attachToWorkspace}.
 */

export function workspaceOptions(workspace: unknown) {
  if (workspace === true) return { create: true }
  if (typeof workspace === 'string' && workspace.trim() !== '') return { create: true, title: workspace.trim() }
  return {}
}

/**
 * Place a freshly created session in the workspace its directory belongs to.
 * `sessionController.create` only records a working directory; the sidebar groups
 * live in a separate registry, so without this step a worker shows up as ungrouped.
 * @param ctx - Host context.
 * @param sessionId - session just created.
 * @param cwd - directory the session was opened in.
 */

/** Canonical spelling of a directory, falling back to the raw value when it cannot resolve. */
async function canonicalPath(path: string) {
  try { return await realpath(path) } catch { return String(path) }
}

/** The directory of a project. DSH 0.4 stores it on the default environment. */
function workspacePath(registry: Services['workspaceRegistry'], workspace: Workspace) {
  if (workspace.path !== undefined) return workspace.path
  const id = workspace.defaultEnvironmentId
  return id === undefined ? undefined : registry.environments?.mainDirectory(id)
}

/** Find a project that already owns this display title at a different directory. */
async function titleOwner(registry: Services['workspaceRegistry'], title: string, cwd: string) {
  if (typeof registry.list !== 'function') return undefined
  const target = await canonicalPath(cwd)
  for (const workspace of registry.list() ?? []) {
    if (workspace === undefined || workspace === null || workspace.title !== title) continue
    const path = workspacePath(registry, workspace)
    if (path === undefined || (await canonicalPath(path)) !== target) return { path }
  }
  return undefined
}

const workspaceWrites = new WeakMap<Host, ReturnType<typeof place>>()

// Serialize title checks with creation across parallel spawns on one host.
export async function attachToWorkspace(ctx: Host, sessionId: string, cwd: string | undefined, options: { create?: boolean; title?: string } = {}) {
  if (!options.create) return place(ctx, sessionId, cwd, options)
  const previous = workspaceWrites.get(ctx) ?? Promise.resolve()
  const write = previous.then(() => place(ctx, sessionId, cwd, options))
  workspaceWrites.set(ctx, write)
  try { return await write }
  finally { if (workspaceWrites.get(ctx) === write) workspaceWrites.delete(ctx) }
}

async function place(ctx: Host, sessionId: string, cwd: string | undefined, options: { create?: boolean; title?: string }) {
  if (typeof cwd !== 'string' || cwd === '') return undefined
  try {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined || registry === null) return undefined

    /* Only create when the caller asked for it: an existing project is reused either way,
     * because `create` returns the record that already owns the canonical path. */
    let workspace
    if (options.create === true && typeof registry.create === 'function') {
      /* The registry rejects a directory that does not exist yet, and a brand-new project
       * is exactly that, so the path is materialised first. */
      await mkdir(cwd, { recursive: true }).catch(() => {})
      const title = typeof options.title === 'string' && options.title.trim() !== '' ? options.title.trim() : undefined
      const owner = await registry.resolveByPath?.(cwd)
      if (owner !== undefined && owner !== null) {
        workspace = owner
      } else {
        /* The registry dedupes by canonical path only, so one title can name several
         * projects. Refuse that: the caller asked to group this directory, not to create a
         * second project with a name that already means somewhere else. */
        const named = title ?? basename(cwd)
        const clash = named === undefined || named === '' ? undefined : await titleOwner(registry, named, cwd)
        if (clash !== undefined) {
          return { skipped: true, reason: 'duplicate-title', title: named, existingPath: clash.path, path: cwd }
        }
        workspace = await registry.create(cwd, title)
      }
    } else {
      workspace = await registry.resolveByPath?.(cwd)
    }

    await workspace?.attachSession?.(sessionId)
    return workspace === undefined || workspace === null
      ? undefined
      : { id: workspace.id, title: workspace.title, path: workspacePath(registry, workspace) }
  } catch {
    /* Grouping is cosmetic: a failure here must not fail the dispatch. */
    return undefined
  }
}


/**
 * Restore the worker registry written by a previous process.
 * @param settings - resolved settings.
 * @param state - worker bookkeeping to fill.
 */

export function finalAnswer(ctx: Host, sessionId: string, sinceSeq: number, settings: Settings) {
  const session = ctx.get('sessions')?.get?.(sessionId)
  if (session === undefined || session === null) return { text: '', truncated: false }
  let last = ''
  for (const event of session.snapshotEvents()) {
    if (Number(event.seq) <= sinceSeq) continue
    if (event.type !== 'assistant/message') continue
    const blocks = Array.isArray(event.data?.message?.content) ? event.data.message.content : []
    const value = blocks
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (value !== '') last = value
  }
  if (last.length <= settings.maxResultChars) return { text: last, truncated: false }
  /* Keep the head: a conclusion states its verdict first. */
  return { text: `${last.slice(0, settings.maxResultChars)}\n\n…`, truncated: true }
}

/**
 * Describe one worker the way `wait_agent` does: a string state, or its final answer.
 * @param ctx - Host context.
 * @param sessionId - worker session.
 * @param state - dispatch bookkeeping.
 * @param settings - resolved settings.
 * @returns 'not_found' | 'running' | 'pending' | { completed } | { errored }.
 */

export function workerStatus(ctx: Host, sessionId: string, state: State, settings: Settings) {
  if (!state.dispatched.has(sessionId)) return 'not_found'
  let record
  for (const candidate of state.workers.values()) {
    if (candidate.sessionId === sessionId) record = candidate
  }
  if (record?.status === 'closed') return 'closed'
  if (record?.outcome !== undefined) return record.outcome
  const session = ctx.get('sessions')?.get?.(sessionId)
  if (session === undefined || session === null) {
    /* After a restart the session is cold; a cached terminal outcome is still valid. */
    if (record?.outcome !== undefined) return record.outcome
    return 'offline'
  }
  if (ctx.get('agents')?.get?.(sessionId)?.status === 'running') return 'running'
  const since = Number(state.baseline.get(sessionId) ?? 0)
  const end = lastTurnEnd(session, since)
  if (end === undefined) return 'pending'
  const reason = end.reason?.kind ?? 'unknown'
  if (reason !== 'completed') return { errored: String(reason) }
  const answer = finalAnswer(ctx, sessionId, since, settings)
  return { completed: answer.text }
}

/**
 * Latest `turn/end` after a sequence, with its reason.
 * @param session - live session.
 * @param sinceSeq - only consider turns that ended after this event.
 * @returns the payload, or undefined when the turn has not ended yet.
 */

export function lastTurnEnd(session: Session, sinceSeq: number) {
  let found
  for (const event of session.snapshotEvents()) {
    if (Number(event.seq) <= sinceSeq) continue
    if (event.type === 'turn/end') found = event.data
  }
  return found
}

/**
 * Read one session snapshot without waiting.
 * @param ctx - Host context.
 * @param sessionId - session to read.
 * @param sinceSeq - only count assistant messages after this sequence.
 * @param settings - resolved settings.
 * @returns text, run state, and the session head sequence.
 */

export function readOnce(ctx: Host, sessionId: string, sinceSeq: number, settings: Settings, windows?: number[][]) {
  const session = ctx.get('sessions')?.get?.(sessionId)
  if (session === undefined || session === null) throw new Error(`session ${sessionId} is not live`)
  const collected = collectAssistant(ctx, sessionId, sinceSeq, settings, windows)
  return {
    sessionId,
    running: ctx.get('agents')?.get?.(sessionId)?.status === 'running',
    lastSeq: Number(session.seq ?? 0),
    truncated: collected.truncated,
    text: collected.text,
  }
}

export function safeTitle(service: Services['sessionTitle']|undefined, session: Session) {
  try {
    const snapshot = service?.get?.(session)
    return typeof snapshot?.title === 'string' && snapshot.title !== '' ? snapshot.title : undefined
  } catch {
    return undefined
  }
}

/**
 * Accept a request only when it carries the capability token in the path or as a bearer.
 * @param request - node request.
 * @param url - parsed request URL.
 * @param token - expected token.
 * @returns whether the request may proceed.
 */
