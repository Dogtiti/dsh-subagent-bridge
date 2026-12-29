import { BridgeError } from './diagnostics.js'
import { errorMessage } from './utils.js'
import type { State, Settings, Profile, Operation, Model, RouteOptions, Route, Candidate, Choice, Usage } from './types.js'
import type { Host } from './host.js'
import { dirname, resolve } from 'node:path'
import { applyModelSpec, prepareModel } from './sessions.js'

function candidate(entry?: Choice) {
  const value = typeof entry === 'string' ? { model: entry } : entry
  if (typeof value?.model !== 'string' || !value.model.trim()) throw new BridgeError('candidateModel')
  return { model: value.model.trim(), reasoningEffort: value.reasoningEffort }
}

export function normalizeRoute(entry?: Route) {
  // A single model can carry its own fallback and strategy, just like a pool.
  const route = typeof entry === 'string' ? { model: entry } : Array.isArray(entry) ? { pool: entry } : entry
  const pool = route && 'pool' in route ? route.pool : [route]
  if (
    !Array.isArray(pool) ||
    !pool.length ||
    pool.length > 32 ||
    !Array.isArray(route?.fallback ?? []) ||
    (route?.fallback?.length ?? 0) > 32
  )
    throw new BridgeError('modelPool')
  return {
    pool: pool.map(candidate),
    fallback: (route?.fallback ?? []).map(candidate),
    strategy: route?.strategy === 'random' ? 'random' : 'round_robin',
  }
}

export const modes = ['auto', 'manual', 'off', 'strict']

// Merge from the filesystem root to the current directory. Route-only
// overrides must not reset inherited orchestration or hook policies.
export function preferences(state: State, settings: Settings, root?: string) {
  const defaults = settings.orchestrator ?? {}
  const global = state.preferences?.['*'] ?? {}
  const profile = {
    planner: 'caller',
    concurrency: 8,
    maxRevisions: 1,
    mode: 'auto',
    ...defaults,
    ...global,
    routes: { ...settings.routes, ...defaults.routes, ...global.routes },
  }
  const dirs = []
  for (let dir = root && resolve(root); dir; dir = dirname(dir)) {
    dirs.push(dir)
    if (dirname(dir) === dir) break
  }
  for (const dir of dirs.reverse()) {
    const { routes, ...local } = state.preferences?.[dir] ?? {}
    Object.assign(profile, local)
    Object.assign(profile.routes, settings.projectRoutes?.[dir], routes)
  }
  return profile
}

export function validatePreferences(input: Profile) {
  const mode = input.mode ?? 'auto'
  if (!modes.includes(mode)) throw new BridgeError('invalidMode')
  const result = {
    ...(input.mode == null ? {} : { mode }),
    planner: input.planner === 'caller' ? 'caller' : candidate(input.planner),
    executor: input.executor == null && mode === 'off' ? undefined : normalizeRoute(input.executor),
    routes: {} as Record<string, Route>,
    concurrency: input.concurrency ?? 8,
    maxRevisions: input.maxRevisions ?? 1,
    independentReview: input.independentReview === true,
    escalate: input.escalate === true,
  }
  if (
    !Number.isInteger(result.concurrency) ||
    result.concurrency < 1 ||
    result.concurrency > 32 ||
    !Number.isInteger(result.maxRevisions) ||
    result.maxRevisions < 0 ||
    result.maxRevisions > 5
  )
    throw new BridgeError('invalidLimits')
  for (const [key, route] of Object.entries(input.routes ?? {})) {
    if (!/^[a-z][a-z0-9_-]{0,40}$/.test(key)) throw new BridgeError('taskType')
    result.routes[key] = normalizeRoute(route)
  }
  return result
}

function candidates(state: State, settings: Settings, root: string | undefined, type: string) {
  const profile = preferences(state, settings, root)
  const named = Object.hasOwn(profile.routes, type)
  const route = named ? profile.routes[type] : profile.executor
  if (!route) throw new BridgeError('routeRequired', type)
  const { pool, fallback, strategy } = normalizeRoute(route)
  const key = JSON.stringify([root, named ? type : '*'])
  state.cursors ??= {}
  const start =
    strategy === 'random' ? Math.floor(Math.random() * pool.length) : (state.cursors[key] ?? 0) % pool.length
  state.cursors[key] = start + 1
  // A named route with no separate reserve may use the configured executor.
  // Never infer a provider, cross task categories or change a pinned model.
  if (named && !fallback.length && profile.executor) {
    const reserve = normalizeRoute(profile.executor)
    fallback.push(...reserve.pool, ...reserve.fallback)
  }
  return [...pool.slice(start), ...pool.slice(0, start), ...fallback]
}

// Freeze the order once, before a new workspace, checkout or session is allocated.
// Prepare only the first viable choice. A controller can still reject it locally.
export async function prepareRoute(ctx: Host, state: State, settings: Settings, root: string | undefined, { type, model, reasoningEffort, remaining }: RouteOptions) {
  if (!model && !type && !remaining) return { choices: [], skipped: [] as string[] }
  const choices: Candidate[] = model ? [{ model }] : remaining ?? candidates(state, settings, root, type!)
  const unique = choices.filter((choice, i) => choices.findIndex(c => c.model === choice.model) === i)
  const skipped: string[] = []
  for (const [i, choice] of unique.entries()) {
    try {
      const prepared = await prepareModel(ctx, choice.model, reasoningEffort ?? choice.reasoningEffort)
      return { prepared, choices: unique.slice(i), skipped }
    } catch (error) {
      skipped.push(choice.model)
      if (i === unique.length - 1) {
        if (model) throw error
        throw new Error('No available model for ' + type + ' (' + skipped.join(', ') + '). Configure a fallback. ' + errorMessage(error))
      }
    }
  }
  throw new Error('No remaining route candidates')
}

export async function routeModel(ctx: Host, state: State, settings: Settings, sessionId: string, root: string | undefined, options: RouteOptions & { plan?: Awaited<ReturnType<typeof prepareRoute>> }) {
  const { prepared, choices, skipped } = options.plan ?? await prepareRoute(ctx, state, settings, root, options)
  if (!choices.length) return {}
  for (const [i, choice] of choices.entries()) {
    try {
      const appliedModel = await applyModelSpec(ctx, sessionId, choice.model,
        options.reasoningEffort ?? choice.reasoningEffort, i === 0 ? prepared : undefined)
      return { appliedModel, remaining: choices.slice(i + 1), skippedModels: skipped.length ? skipped : undefined }
    } catch (error) {
      skipped.push(choice.model)
      if (i === choices.length - 1) throw error
    }
  }
  return {}
}

export function fallbackFor(op?: Operation) {
  if (
    !op?.endedAt ||
    !op.retryable ||
    op.budgetExceeded ||
    op.cancelRequested ||
    op.busyAtDispatch ||
    op.mode === 'steer' ||
    !op.remaining?.length ||
    op.nextOperationId
  )
    return
  return { remaining: op.remaining, retryOf: op.operationId }
}

export const modelKey = (model?: Model) => (model ? model.provider + '/' + model.model : '(unknown)')
export const dayKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 10)

// DSH accounts for uncached input and cache reads/writes separately.
export function estimate(settings: Settings, model: Model | undefined, usage?: Usage) {
  const rates = settings.prices?.[modelKey(model)]
  if (!rates || !usage || !Number.isFinite(usage.inputTokens) || !Number.isFinite(usage.outputTokens)) return null
  let amount = 0
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    const count = usage[key + 'Tokens'] ?? 0
    if (!count) continue
    const rate = rates[key] ?? (key.startsWith('cache') ? rates.input : undefined)
    if (!Number.isFinite(rate) || rate < 0 || count < 0) return null
    amount += (count * rate) / 1e6
  }
  return amount
}

export function checkBudget(state: State, settings: Settings, limit?: number) {
  if (limit != null && (!Number.isFinite(limit) || limit <= 0)) throw new Error('budget must be positive')
  if (settings.taskBudget === 0) throw new Error('Task budget is zero')
  if (settings.dailyBudget != null && (state.daily?.[dayKey()] ?? 0) >= settings.dailyBudget) {
    throw new Error('Daily estimated spending limit reached')
  }
}

export function account(state: State, _settings: Settings, op: Operation) {
  const day = dayKey(op.endedAt)
  state.daily ??= {}
  state.daily[day] = (state.daily[day] ?? 0) + (op.estimatedCost ?? 0)
  state.dailyUnpriced ??= {}
  if (op.estimatedCost == null && !op.retryable && op.status !== 'aborted')
    state.dailyUnpriced[day] = (state.dailyUnpriced[day] ?? 0) + 1
  for (const date of Object.keys(state.daily)) {
    if (date < dayKey(Date.now() - 31 * 86400000)) {
      delete state.daily[date]
      delete state.dailyUnpriced[date]
    }
  }
  if (op.estimatedCost != null && op.estimatedCost >= (op.budget ?? Infinity)) op.budgetExceeded = true
  const flow = op.workflowId == null ? undefined : state.workflows.get(op.workflowId)
  if (!flow) return
  flow.spent = (flow.spent ?? 0) + (op.estimatedCost ?? 0)
  if (op.estimatedCost == null && !op.retryable && op.status !== 'aborted') flow.unpriced = (flow.unpriced ?? 0) + 1
  if (flow.budget != null && (flow.spent >= flow.budget || flow.unpriced)) {
    flow.budgetExceeded = true
    op.budgetExceeded = true
  }
}

export function tokenTotal(usage?: Usage) {
  if (usage && Number.isFinite(usage.totalTokens)) return usage.totalTokens
  const parts = [usage?.inputTokens, usage?.outputTokens, usage?.cacheReadTokens, usage?.cacheWriteTokens]
  return parts.some(Number.isFinite) ? parts.reduce<number>((sum, n) => sum + (n != null && Number.isFinite(n) ? n : 0), 0) : undefined
}

// Keep run outcomes separate from process-local communication counters.
// A first-pass acceptance requires an actual final decision, not a finished worker.
export function collaborationStats(state: State) {
  const flows = [...state.workflows.values()].filter(f => f.orchestrated && Number.isSafeInteger(f.revisions))
  const accepted = flows.filter(f => f.status === 'completed' && f.reviews?.at(-1)?.verdict === 'accept')
  const fallbacks = [...state.operations.values()].filter(op => op.retryOf && op.endedAt)
  return {
    accepted: accepted.length,
    firstPass: accepted.filter(f => !f.revisions && f.reviews.every(r => r.verdict === 'accept')).length,
    revisions: flows.reduce((n, f) => n + f.revisions, 0),
    reviews: flows.reduce((n, f) => n + (f.reviews?.filter(r => r.role === 'independent').length ?? 0), 0),
    fallbacks: fallbacks.length,
    recovered: fallbacks.filter(op => op.status === 'completed').length,
    replayHits: state.replayHits ?? 0,
    compact: state.compactReads,
  }
}

export function usageReport(state: State, settings: Settings, { root, type, model, day }: { root?: string; type?: string; model?: string; day?: string } = {}) {
  const groups = new Map<string, {
    root?: string
    type: string
    model: string
    count: number
    durationMs: number
    estimatedCost: number
    unpriced: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    totalTokens: number
  }>()
  for (const op of state.operations.values()) {
    if (!op.endedAt || ['rejected', 'cancelled'].includes(op.status)) continue
    if ((day && dayKey(op.endedAt) !== day) || (root && root !== op.root) || (type && type !== op.type)) continue
    const name = modelKey(op.model)
    if (model && name !== model) continue
    const key = JSON.stringify([op.root, op.type, name])
    let row = groups.get(key)
    if (!row) {
      row = {
        root: op.root,
        type: op.type,
        model: name,
        count: 0,
        durationMs: 0,
        estimatedCost: 0,
        unpriced: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
      }
      groups.set(key, row)
    }
    row.count++
    row.durationMs += op.durationMs ?? 0
    if (op.estimatedCost == null) row.unpriced++
    else row.estimatedCost += op.estimatedCost
    const u = op.usage ?? {}
    for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const)
      row[field] += u[field] ?? 0
    row.totalTokens += tokenTotal(u) ?? 0
  }
  const today = dayKey()
  const todayUnpriced = state.dailyUnpriced?.[today] ?? 0
  const todayPriced = state.daily?.[today] ?? 0
  return {
    groups: [...groups.values()].map(row => row.unpriced
      ? { ...row, estimatedCost: null, pricedSubtotal: row.unpriced < row.count ? row.estimatedCost : null }
      : row),
    currency: settings.currency ?? 'USD',
    today: todayUnpriced ? null : todayPriced,
    todayUnpriced,
    ...(todayUnpriced && todayPriced ? { todayPricedSubtotal: todayPriced } : {}),
    dailyBudget: settings.dailyBudget ?? null,
    retainedOperations: state.operations.size,
  }
}
