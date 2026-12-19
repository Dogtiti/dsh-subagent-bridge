import { boardResult, boardSnapshot, boardWorkflow } from './board.js'
import { collaboration } from './collaboration.js'
import { buildInfo } from './constants.js'
import { hasActiveFlow, hasActiveWork, panelEvents } from './panel-events.js'

function projects(state, settings) {
  const roots = new Set([...Object.keys(state.preferences ?? {}), ...Object.keys(settings?.projectRoutes ?? {})])
  for (const job of state.workflows?.values() ?? []) roots.add(job.cwd)
  for (const worker of state.workers?.values() ?? []) roots.add(worker.root)
  return [...roots].filter(path => path && path !== '*' && path !== '(default)').sort()
}

function localHookRequest(admit, request) {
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
export function dashboardRoute(ctx, api, ready, state = {}, settings, admit = input => ctx.connection?.admit?.(input)) {
  const updates = state.panelEvents ??= panelEvents()
  const activeFlow = () => hasActiveFlow(state)
  const headers = {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy':
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  }
  const json = (value, status = 200) => Response.json(value, { headers, status })
  return {
    path: '/api/subagent-bridge',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request) {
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
        return json({ error: 'Unknown resource' }, 404)
      }
      if (
        request.method !== 'POST' ||
        request.headers.get('x-bridge-panel') !== '1' ||
        request.headers.get('sec-fetch-site') === 'cross-site'
      )
        return json({ error: 'Forbidden' }, 403)
      try {
        const { action, args = {} } = await request.json()
        // Capture before any asynchronous read so a concurrent change cannot
        // be acknowledged by an older snapshot.
        const rev = updates.rev
        // Compare with the installed package only when a page opens or the
        // user requests a refresh. SSE updates never need a manifest read.
        const info = args.checkBuild ? buildInfo() : undefined
        const view = data => Response.json(data, {
          headers: { ...headers, 'x-bridge-rev': String(rev), 'x-bridge-active': String(hasActiveWork(state)), 'x-bridge-flow': String(activeFlow()),
            ...(info && { 'x-bridge-build': info.buildId, 'x-bridge-installed': info.installedBuildId }) },
        })
        if (action === 'projects') return view({ projects: projects(state, settings) })
        if (action === 'usage') return view({
          usage: await api.usage(), priced: Object.keys(settings?.prices ?? {}).length > 0,
        })
        if (action === 'codexHooks') {
          if (!localHookRequest(admit, request)) {
            return json({ error: '请从本机 DSH 打开面板配置 Codex Hook。' }, 403)
          }
          if (args.action !== 'status' && args.confirm !== true) return json({ error: '请确认 Hook 操作。' }, 400)
          return json(await api.codexHooks(args.action))
        }
        if (action === 'collaboration') {
          await state.reconcile?.()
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
          const routes = await Promise.all(
            (llm?.listProviders?.() ?? []).map(async ({ id }) => {
              try {
                return (await llm.listModels(id)).map((m) => id + '/' + m.id)
              } catch {
                return []
              }
            }),
          )
          return json(routes.flat().sort())
        }
        if (action === 'workflow' && !['status', 'cancel', 'resume', 'rerun'].includes(args.action ?? 'status'))
          return json({ error: 'Unsupported action' }, 400)
        if (!['policy', 'configure', 'result', 'cancel', 'workflow'].includes(action))
          return json({ error: 'Unknown action' }, 400)
        const result = await api[action](args)
        if (action === 'result') return json(boardResult(state, result, ctx))
        if (action === 'workflow' && result.workflowId) return json(boardWorkflow(ctx, state, result))
        return json(result)
      } catch (error) {
        return json({ error: error.message }, 400)
      }
    },
  }
}

// Keep the owner route available on older hosts without the verifier. Cordis
// traces connection.admit() back to the *calling* fiber for authentication.
export function registerDashboard(ctx, api, ready, state, settings) {
  ctx.inject(['connection'], host => {
    let admit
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
