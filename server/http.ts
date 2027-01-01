import type { IncomingMessage, ServerResponse } from 'node:http'
import type { BridgeApi, Answer } from './api.js'
import { formTransport, type Elicit } from './elicitation.js'

type ServerOptions = { api: BridgeApi; token: string; host?: string; port: number; isReady?: () => boolean }
type RpcParams = {
  name: string
  protocolVersion?: string
  arguments?: {
    request_id?: string
    retry?: boolean
    reopen?: boolean
    reopenKey?: string
    include_text?: boolean
    offset?: number
    goal?: string
    task_name?: string
    type?: string
    budget?: number
    isolation?: string
    worker?: string
    workflowId?: string
    operationId?: string
    instance?: string
    from?: string
    fork_turns?: string
    cwd?: string
    agentPreset?: string
    team?: boolean
    workspace?: boolean | string
    mode?: string
    model?: string
    reasoningEffort?: string
    message?: string
    answers?: Answer[]
    targets?: string[]
    timeoutMs?: number
    timeoutSeconds?: number
    prompt?: string
    sessionId?: string
    sinceSeq?: number
    waitSeconds?: number
    text?: string
    limit?: number
  }
}
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { dirname } from 'node:path'
import { BUILD_ID, MAX_BODY_BYTES, PACKAGE_VERSION, PROTOCOL_VERSIONS } from './constants.js'
import { requireTaskName } from './registry.js'
import { BRIDGE_INSTRUCTIONS, ORCHESTRATOR } from './prompts.js'
import { diagnosticOf } from './diagnostics.js'
import { TOOLS } from './tools.js'
import { errorResponse, ok, requireString, text } from './utils.js'

export function createBridgeServer({ api, token, host = '127.0.0.1', port, isReady = () => true }: ServerOptions) {
  const forms = formTransport()
  const handler = createHandler(api, token, forms)
  const server = createServer((request, response) => {
    if (!isReady()) return response.writeHead(503).end()
    void handler(request, response)
  })
  const bound = () => {
    const address = server.address()
    return address && typeof address !== 'string' ? address.port : port
  }
  return {
    get port() {
      return bound()
    },
    get url() {
      return `http://${host}:${bound()}/mcp/${token}`
    },
    listen() {
      return new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error)
        server.once('error', onError)
        server.listen(port, host, () => {
          server.off('error', onError)
          resolve()
        })
      })
    },
    close() {
      forms.close()
      return new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}

/**
 * Build the node request handler.
 * @param api - bridge operations.
 * @param token - capability token; every request must carry it.
 * @returns a node request handler.
 */

export function createHandler(api: BridgeApi, token: string, forms = formTransport()) {
  return async function safeHandle(request: IncomingMessage, response: ServerResponse) {
    try {
      await handle(request, response)
    } catch {
      if (response.destroyed || response.writableEnded) return
      if (response.headersSent) {
        response.destroy()
        return
      }
      try {
        response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('internal server error')
      } catch {
        response.destroy()
      }
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    let url
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1')
    } catch {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('invalid request target')
      return
    }
    if (!authorized(request, url, token)) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
      return
    }

    if (request.method === 'GET') {
      /* No server-initiated stream in this version. */
      response.writeHead(405, { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' })
      response.end('method not allowed')
      return
    }
    if (request.method === 'DELETE') {
      forms.drop(String(request.headers['mcp-session-id'] ?? ''))
      response.writeHead(204).end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST' })
      response.end()
      return
    }

    let body
    try {
      body = await readBody(request)
    } catch (error) {
      response.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' })
      response.end(error instanceof Error ? error.message : 'body too large')
      return
    }

    let message
    try {
      message = JSON.parse(body)
    } catch {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(errorResponse(null, -32700, 'parse error')))
      return
    }

    /* A long-poll read must stop waiting when the client hangs up. */
    const controller = new AbortController()
    const onClose = () => { if (!response.writableEnded) controller.abort() }
    const onAborted = () => controller.abort()
    response.on('close', onClose)
    request.on('aborted', onAborted)
    if (request.aborted || (response.destroyed && !response.writableEnded)) controller.abort()

    try {
      if (controller.signal.aborted) return
      await forms.route(request, response, message, controller.signal, async ask => {
        const reply = await handleJsonRpc(message, api, { signal: controller.signal, ask })
        if (controller.signal.aborted || response.destroyed || response.writableEnded) return
        if (reply === null) response.writeHead(202).end()
        else if (response.headersSent) response.end('event: message\ndata: ' + JSON.stringify(reply) + '\n\n')
        else {
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(reply))
        }
      })
    } finally {
      response.off('close', onClose)
      request.off('aborted', onAborted)
    }
  }
}

/**
 * Handle one JSON-RPC message.
 * @param message - parsed request or notification.
 * @param api - bridge operations.
 * @param options - caller cancellation.
 * @returns the response, or null for a notification.
 */

export async function handleJsonRpc(message: unknown, api: BridgeApi, options: { signal?: AbortSignal; ask?: Elicit } = {}) {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) {
    return errorResponse(null, -32600, 'invalid request')
  }
  const { id, method, params } = message as { id?: unknown; method?: unknown; params?: RpcParams }
  if (typeof method !== 'string') return errorResponse(id ?? null, -32600, 'invalid request')
  if (id === undefined || id === null) return null

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion
      const version = requested && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0]
      return ok(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        instructions: BRIDGE_INSTRUCTIONS,
        serverInfo: { name: 'dsh-subagent-bridge', version: PACKAGE_VERSION, buildId: BUILD_ID },
      })
    }
    case 'ping':
      return ok(id, {})
    case 'prompts/list':
      return ok(id, { prompts: [{ name: 'orchestrate', description: 'Plan and verify here, execute through DSH',
        arguments: [{ name: 'goal', description: 'Goal and constraints', required: true }] }] })
    case 'prompts/get': {
      const goal = params?.arguments?.goal
      if (params?.name !== 'orchestrate' || typeof goal !== 'string' || !goal.trim()) {
        return errorResponse(id, -32602, 'Expected orchestrate with a non-empty goal')
      }
      return ok(id, { messages: [{ role: 'user', content: { type: 'text',
        text: ORCHESTRATOR + '\nRead dsh_policy for this project. Use orchestration mode for this request:\n' + goal } }] })
    }
    case 'tools/list':
      return ok(id, { tools: TOOLS })
    case 'tools/call':
      return callTool(id, params, api, options.signal, options.ask)
    default:
      return errorResponse(id, -32601, `unknown method ${JSON.stringify(method)}`)
  }
}

/**
 * Run one MCP tool call.
 * @param id - JSON-RPC id.
 * @param params - `{ name, arguments }`.
 * @param api - bridge operations.
 * @param signal - caller cancellation.
 * @returns the JSON-RPC response; tool failures travel inside `isError`.
 */

export async function callTool(id: unknown, params: RpcParams | undefined, api: BridgeApi, signal?: AbortSignal, ask?: Elicit) {
  const toolName = params?.name
  const args = params?.arguments ?? {}
  try {
    const extended = { dsh_status: 'status', dsh_result: 'result', dsh_logs: 'logs', dsh_cancel: 'cancel',
      dsh_usage: 'usage', dsh_worktree: 'worktree', dsh_batch: 'batch', dsh_policy: 'policy',
      dsh_orchestrate: 'orchestrate', dsh_workflow: 'workflow' } as const satisfies Record<string, keyof BridgeApi>
    if (args.isolation !== undefined && args.isolation !== 'worktree') throw new Error('Unsupported isolation')
    if (toolName && Object.hasOwn(extended, toolName)) {
      const method = extended[toolName as keyof typeof extended]
      return ok(id, text(await api[method]({ ...args, signal })))
    }
    const routing = { type: args.type, budget: args.budget, isolation: args.isolation }
    switch (toolName) {
      case 'dsh_list_sessions':
        return ok(id, text(await api.listSessions()))
      case 'dsh_spawn': {
        const taskName = requireTaskName(args.task_name)
        const message = requireString(args.message, 'message')
        const forkTurns = args.fork_turns === 'all' ? 'all' : 'none'
        if (forkTurns === 'all' && (typeof args.from !== 'string' || args.from === '')) {
          throw new Error('from is required when fork_turns is "all"')
        }
        return ok(
          id,
          text(
            await api.spawn({
              ...routing, request_id: args.request_id, retry: args.retry,
              taskName,
              message,
              forkTurns,
              from: args.from,
              cwd: args.cwd,
              agentPreset: typeof args.agentPreset === 'string' && args.agentPreset !== '' ? args.agentPreset : undefined,
              team: args.team === true ? true : undefined,
              workspace: args.workspace === true || (typeof args.workspace === 'string' && args.workspace !== '') ? args.workspace : undefined,
              mode: args.mode === 'steer' ? 'steer' : undefined,
              model: typeof args.model === 'string' && args.model !== '' ? args.model : undefined,
              reasoningEffort:
                typeof args.reasoningEffort === 'string' && args.reasoningEffort !== '' ? args.reasoningEffort : undefined,
            }),
          ),
        )
      }
      case 'dsh_followup': {
        const worker = requireString(args.worker, 'worker')
        const message = requireString(args.message, 'message')
        return ok(
          id,
          text(
            await api.followup({
              ...routing,
              worker,
              message,
              mode: args.mode === 'steer' ? 'steer' : undefined,
              model: typeof args.model === 'string' && args.model !== '' ? args.model : undefined,
              reasoningEffort:
                typeof args.reasoningEffort === 'string' && args.reasoningEffort !== '' ? args.reasoningEffort : undefined,
            }),
          ),
        )
      }
      case 'dsh_close': {
        const worker = requireString(args.worker, 'worker')
        return ok(id, text(await api.close({ worker })))
      }
      case 'dsh_decide': {
        if (Object.keys(args).some(key => !['targets', 'workflowId', 'reopen', 'reopenKey'].includes(key)))
          throw new Error('Only the user can answer a decision form')
        return ok(id, text(await api.decide(args, ask)))
      }
      case 'dsh_answer': {
        const worker = requireString(args.worker, 'worker')
        if (!Array.isArray(args.answers) || args.answers.length === 0) throw new Error('answers must be a non-empty array')
        const answers = args.answers.map((entry, index) => {
          const questionId = requireString(entry?.id, `answers[${index}].id`)
          if (!Array.isArray(entry?.selected)) throw new Error(`answers[${index}].selected must be an array`)
          return {
            id: questionId,
            selected: entry.selected.map((label, at) => requireString(label, `answers[${index}].selected[${at}]`)),
            ...(typeof entry.custom === 'string' && entry.custom !== '' ? { custom: entry.custom } : {}),
          }
        })
        return ok(id, text(await api.answer({ worker, answers, workflowId: args.workflowId, operationId: args.operationId, instance: args.instance })))
      }
      case 'dsh_abort':
        return ok(id, text(await api.abort({ request_id: args.request_id, worker: args.worker })))
      case 'dsh_list_workers': {
        const rows = await api.listWorkers(args)
        if (args.include_text !== false) return ok(id, { content: [{ type: 'text', text: JSON.stringify(rows) }] })
        // Budget the actual JSON-RPC envelope, including escaping and UTF-8.
        // Never slice an identifier. A single oversized row still makes progress.
        const page = (count: number) => ok(id, {
          content: [{ type: 'text', text: JSON.stringify(rows.slice(0, count)) }],
          _meta: { nextOffset: count ? (args.offset ?? 0) + count : null },
        })
        let low = Math.min(1, rows.length), high = rows.length
        while (low < high) {
          const mid = Math.ceil((low + high) / 2)
          if (Buffer.byteLength(JSON.stringify(page(mid))) < 65536) low = mid
          else high = mid - 1
        }
        return page(low)
      }
      case 'dsh_wait': {
        if (!Array.isArray(args.targets) || args.targets.length === 0) throw new Error('targets must be a non-empty array')
        const targets = args.targets.map((target, index) => requireString(target, `targets[${index}]`))
        const timeoutMs = args.timeoutMs === undefined ? undefined : Number(args.timeoutMs)
        if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
          throw new Error('timeoutMs must be a positive number')
        }
        return ok(id, text(await api.wait({ targets, timeoutMs, signal })))
      }
      case 'dsh_task': {
        const prompt = requireString(args.prompt, 'prompt')
        const sessionId = args.sessionId === undefined ? undefined : requireString(args.sessionId, 'sessionId')
        const timeoutSeconds = args.timeoutSeconds === undefined ? undefined : Number(args.timeoutSeconds)
        if (timeoutSeconds !== undefined && (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0)) {
          throw new Error('timeoutSeconds must be a positive number')
        }
        return ok(
          id,
          text(
            await api.task({
              ...routing, request_id: args.request_id, retry: args.retry,
              prompt,
              cwd: typeof args.cwd === 'string' && args.cwd !== '' ? args.cwd : undefined,
              sessionId,
              agentPreset: typeof args.agentPreset === 'string' && args.agentPreset !== '' ? args.agentPreset : undefined,
              team: args.team === true ? true : undefined,
              workspace: args.workspace === true || (typeof args.workspace === 'string' && args.workspace !== '') ? args.workspace : undefined,
              mode: args.mode === 'steer' ? 'steer' : undefined,
              model: typeof args.model === 'string' && args.model !== '' ? args.model : undefined,
              reasoningEffort:
                typeof args.reasoningEffort === 'string' && args.reasoningEffort !== '' ? args.reasoningEffort : undefined,
              timeoutSeconds,
              signal,
            }),
          ),
        )
      }
      case 'dsh_dispatch': {
        const sessionId = requireString(args.sessionId, 'sessionId')
        const message = requireString(args.text, 'text')
        const mode = args.mode === 'steer' ? 'steer' : 'queue'
        return ok(id, text(await api.dispatch({ sessionId, text: message, mode })))
      }
      case 'dsh_read_result': {
        const sessionId = requireString(args.sessionId, 'sessionId')
        const sinceSeq = Number(args.sinceSeq)
        if (!Number.isFinite(sinceSeq) || sinceSeq < 0) throw new Error('sinceSeq must be a non-negative number')
        const waitSeconds = args.waitSeconds === undefined ? undefined : Number(args.waitSeconds)
        if (waitSeconds !== undefined && (!Number.isFinite(waitSeconds) || waitSeconds < 0)) {
          throw new Error('waitSeconds must be a non-negative number')
        }
        return ok(id, text(await api.readResult({ sessionId, sinceSeq, waitSeconds, signal })))
      }
      default:
        return errorResponse(id, -32602, `unknown tool ${JSON.stringify(toolName)}`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Request failed'
    const diagnostic = diagnosticOf(error)
    return ok(id, { content: [{ type: 'text', text: message }], isError: true, ...(diagnostic && { _meta: { diagnostic } }) })
  }
}

export function authorized(request: IncomingMessage, url: URL, token: string) {
  const expected = Buffer.from(token)
  const fromPath = url.pathname.startsWith('/mcp/') ? url.pathname.slice('/mcp/'.length) : ''
  if (fromPath !== '' && safeEqual(fromPath, expected)) return true
  const header = request.headers.authorization
  if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
    return safeEqual(header.slice(7).trim(), expected)
  }
  return false
}

/**
 * Compare two secrets without early exit.
 * @param candidate - presented value.
 * @param expected - expected value.
 * @returns whether they match.
 */

export function safeEqual(candidate: string, expected: Buffer) {
  const left = Buffer.from(String(candidate))
  if (left.length !== expected.length) return false
  return timingSafeEqual(left, expected)
}

/**
 * Read a request body with a size cap.
 * @param request - node request.
 * @returns the body text.
 */

export async function readBody(request: IncomingMessage) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Read the persisted token, minting one on first use.
 * @param endpointFile - endpoint file path.
 * @returns the token.
 */

export async function loadOrCreateToken(endpointFile: string) {
  try {
    const parsed = JSON.parse(await readFile(endpointFile, 'utf8'))
    if (typeof parsed?.token === 'string' && /^[A-Za-z0-9_-]{32,}$/.test(parsed.token)) return parsed.token
  } catch {
    /* First run, or an unreadable file: mint a new token. */
  }
  return randomBytes(24).toString('base64url')
}

/**
 * Persist the endpoint description for humans and client setup.
 * @param endpointFile - endpoint file path.
 * @param value - endpoint description.
 */

export async function writeEndpointFile(endpointFile: string, value: object) {
  await mkdir(dirname(endpointFile), { recursive: true, mode: 0o700 })
  const tmp = endpointFile + '.tmp-' + randomBytes(8).toString('hex')
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(tmp, endpointFile)
  } finally {
    await rm(tmp, { force: true })
  }
}

/**
 * Validate one string argument.
 * @param value - candidate.
 * @param label - argument name used in the error.
 * @returns the string.
 */
