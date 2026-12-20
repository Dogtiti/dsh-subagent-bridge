import { BridgeError, diagnosticOf } from './diagnostics.js'
import { errorMessage } from './utils.js'
import type { State, Settings } from './types.js'
import type { Host, Admit } from './host.js'
import { createState, type BridgeApi } from './api.js'
import { DEFAULTS } from './settings.js'
import { boardResult, boardSnapshot, boardWorkflow } from './board.js'
import { collaboration, currentWorkflow } from './collaboration.js'
import { refresh } from './tracking.js'
import { saveWorkers } from './registry.js'
import { buildInfo } from './constants.js'
import { hasActiveFlow, hasActiveWork, panelEvents } from './panel-events.js'

function projects(state: State, settings: Settings) {
  const roots = new Set([...Object.keys(state.preferences ?? {}), ...Object.keys(settings?.projectRoutes ?? {})])
  for (const job of state.workflows?.values() ?? []) if (job.cwd) roots.add(job.cwd)
  for (const worker of state.workers?.values() ?? []) if (worker.root) roots.add(worker.root)
  return [...roots].filter(path => path && path !== '*' && path !== '(default)').sort()
}

function localHookRequest(admit: Admit, request: Request) {
  // DSH adapts the URL to dsh.internal. Check the original Host and Origin.
  const host = request.headers.get('host')
  const origin = request.headers.get('origin')
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) return false
  if ((request.headers.get('sec-fetch-site') ?? 'same-origin') !== 'same-origin') return false
  if (origin !== null) return origin === 'http://' + host || origin === 'https://' + host

  // Desktop forwards dsh-app://app requests without Origin. Ask DSH to
  // authenticate just its private desktop session, without any web credentials.
  if (!/^127\.0\.0\.1:\d+$/.test(host)) return false
  const cookie = request.headers.get('cookie')
  if (!cookie || !/^dsh-desktop-session=[A-Za-z0-9_-]+$/.test(cookie)) return false
  try {
    return admit({ headers: { host, cookie } })?.peer?.principal?.kind === 'owner'
  } catch {
    return false
  }
}

// The Host's authenticated owner-only fetch channel serves only JSON and
// version events. Never expose the MCP endpoint or token here.
export function dashboardRoute(ctx: Host, api: BridgeApi, ready: Promise<void>, state: State = createState(), settings: Settings = DEFAULTS, admit: Admit = input => ctx.connection?.admit?.(input)) {
  const updates = state.panelEvents ??= panelEvents()
  const activeFlow = () => hasActiveFlow(state)
  const headers = {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy':
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  }
  const json = (value: unknown, status = 200) => Response.json(value, { headers, status })
  const failure = (error: unknown, status: number) =>
    json({ error: errorMessage(error), ...diagnosticOf(error) }, status)
  return {
    path: '/api/subagent-bridge',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request: Request) {
      await ready
      const url = new URL(request.url)
      if (request.method === 'GET') {
        const key = url.searchParams.get('asset')
        if (key === 'probe') return json({ enabled: true, ...buildInfo() })
        if (key === 'rev') return json({ rev: updates.rev, active: hasActiveWork(state), flowActive: activeFlow() })
        if (key === 'events') {
          // Already loaded clients still expect a numeric frame until DSH reloads.
          const activity = request.headers.get('x-bridge-panel') === '1' ? activeFlow : undefined
          return new Response(updates.stream(request.signal, activity), {
            headers: { ...headers, 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' },
          })
        }
        return failure(new BridgeError('unknownResource'), 404)
      }
      if (
        request.method !== 'POST' ||
        request.headers.get('x-bridge-panel') !== '1' ||
        request.headers.get('sec-fetch-site') === 'cross-site'
      )
        return failure(new BridgeError('forbidden'), 403)
      try {
        const { action, args = {} } = await request.json() as {
          action: string
          args?: {
            action?: string
            confirm?: boolean
            workflowId?: string
            instance?: string
            answers?: import('./api.js').Answer[]
            checkBuild?: boolean
            cwd?: string
            operationId?: string
            worker?: string
          }
        }
        // Capture before any asynchronous read so a concurrent change cannot
        // be acknowledged by an older snapshot.
        const rev = updates.rev
        // Compare with the installed package only when a page opens or the
        // user requests a refresh. SSE updates never need a manifest read.
        const info = args.checkBuild ? buildInfo() : undefined
        const view = (data: unknown) => Response.json(data, {
          headers: { ...headers, 'x-bridge-rev': String(rev), 'x-bridge-active': String(hasActiveWork(state)), 'x-bridge-flow': String(activeFlow()),
            ...(info && { 'x-bridge-build': info.buildId, 'x-bridge-installed': info.installedBuildId }) },
        })
        if (action === 'projects') return view({ projects: projects(state, settings) })
        if (action === 'usage') return view({
          usage: await api.usage(), priced: Object.keys(settings?.prices ?? {}).length > 0,
        })
        if (action === 'codexHooks') {
          if (!localHookRequest(admit, request)) {
            return failure(new BridgeError('hookLocalOnly'), 403)
          }
          if (args.action !== 'status' && args.confirm !== true) return failure(new BridgeError('hookConfirmation'), 400)
          return json(await api.codexHooks(args.action ?? ''))
        }
        if (action === 'answer') {
          const { workflowId, operationId, instance, answers } = args
          const op = operationId && state.operations.get(operationId)
          if (!workflowId || !operationId || !instance || !answers || !op || op.workflowId !== workflowId)
            return json({ error: 'Question unavailable' }, 409)
          try {
            const result = await api.answer({ sessionId: op.sessionId, answers, panel: { workflowId, operationId, instance } })
            if (result.answered) return json({ answered: true })
          } catch { /* The caller may have answered it or the worker may be gone. */ }
          return json({ error: 'Question unavailable' }, 409)
        }
        if (action === 'collaboration') {
          await state.reconcile?.()
          // A coalesced tool event may reach Studio before the scheduler's
          // next collection. Read only this flow's live, owned turns. refresh
          // skips unchanged session cursors and never wakes a cold worker.
          const flow = currentWorkflow(state, args.workflowId)
          let changed = false
          if (flow?.status === 'running') {
            for (const job of [flow.control, ...flow.tasks]) {
              if (!job?.operationId || job.status !== 'running') continue
              const op = state.operations.get(job.operationId)
              if (op?.workflowId === flow.id && op.taskName === job.worker && state.owned?.has(op.sessionId))
                changed = refresh(ctx, state, settings, op) || changed
            }
          }
          if (changed) await saveWorkers(settings, state)
          return view(collaboration(state, args.workflowId, ctx))
        }
        if (action === 'board') return view(await boardSnapshot(ctx, state, settings))
        if (action === 'snapshot')
          return json({
            ...(await boardSnapshot(ctx, state, settings)),
            usage: await api.usage(),
          })
        if (action === 'models') {
          const llm = ctx.get('llm')
          if (!llm) return json([])
          const routes = await Promise.all(
            (llm.listProviders?.() ?? []).map(async ({ id }) => {
              try {
                return (await llm.listModels(id)).map((m) => id + '/' + m.id)
              } catch {
                return []
              }
            }),
          )
          return json(routes.flat().sort())
        }
        if (action === 'workflow' && !['status', 'cancel', 'resume', 'rerun', 'reparse'].includes(args.action ?? 'status'))
          return failure(new BridgeError('unsupportedAction'), 400)
        if (!['policy', 'configure', 'result', 'cancel', 'workflow'].includes(action))
          return failure(new BridgeError('unknownAction'), 400)
        if (action === 'result') return json(boardResult(state, await api.result(args), ctx))
        if (action === 'workflow') {
          const result = await api.workflow(args)
          return json('workflowId' in result ? boardWorkflow(ctx, state, result) : result)
        }
        if (action === 'configure') return json(await api.configure(args as Parameters<BridgeApi['configure']>[0]))
        return json(await (action === 'policy' ? api.policy(args) : api.cancel(args)))
      } catch (error) {
        return failure(error, 400)
      }
    },
  }
}

// Keep the owner route available on older hosts without the verifier. Cordis
// traces connection.admit() back to the *calling* fiber for authentication.
export function registerDashboard(ctx: Host, api: BridgeApi, ready: Promise<void>, state: State, settings: Settings) {
  ctx.inject(['connection'], host => {
    let admit: Admit | undefined
    host.inject(['connection', 'connection.authentication'], trusted => {
      trusted.effect(() => {
        admit = request => trusted.connection.admit(request)
        return () => { admit = undefined }
      })
    })
    host.effect(() => {
      const route = dashboardRoute(host, api, ready, state, settings, request => admit?.(request))
      const unregister = host.connection.fetch.register(route)
      return () => {
        state.panelEvents?.close()
        state.panelEvents = undefined
        unregister?.()
      }
    })
  })
}
