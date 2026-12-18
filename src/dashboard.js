import { readFile } from 'node:fs/promises'
import { boardResult, boardSnapshot, boardWorkflow } from './board.js'
import { collaboration } from './collaboration.js'
import { hasActiveWork, panelEvents } from './panel-events.js'

function projects(state, settings) {
  const roots = new Set([...Object.keys(state.preferences ?? {}), ...Object.keys(settings?.projectRoutes ?? {})])
  for (const job of state.workflows?.values() ?? []) roots.add(job.cwd)
  for (const worker of state.workers?.values() ?? []) roots.add(worker.root)
  return [...roots].filter(path => path && path !== '*' && path !== '(default)').sort()
}

function localHookRequest(ctx, request) {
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
  return ctx.connection?.admit?.({ headers: { host, cookie } })?.peer?.principal?.kind === 'owner'
}

// The Host's authenticated owner-only fetch channel serves both the page and
// its small allowlist of actions. Never expose the MCP endpoint or token here.
export function dashboardRoute(ctx, api, ready, state = {}, settings) {
  const updates = state.panelEvents ??= panelEvents()
  // Standalone clients can use the host preference without receiving other settings.
  let preference
  ctx.on?.('settings/document-updated', (ns) => {
    if (ns === 'locale') {
      preference = undefined
      updates.touch()
    }
  })
  function locale() {
    if (preference !== undefined) return preference
    try {
      const settings = ctx.get?.('settings')
      const value = settings?.describe?.({ redactSecrets: true }).find((item) => item.ns === 'locale')?.value
      const lang = value?.preference
      preference = typeof lang === 'string' && lang ? (/^zh(?:-|$)/i.test(lang) ? 'zh' : 'en') : null
      return preference
    } catch {
      // Older hosts may not expose settings. The entry also passes the active language.
      return null
    }
  }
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
        const key = url.searchParams.get('asset') ?? 'index.html'
        if (key === 'probe') return json({ enabled: true })
        if (key === 'locale') return json({ locale: locale() })
        if (key === 'rev') return json({ rev: updates.rev, active: hasActiveWork(state) })
        if (key === 'events') return new Response(updates.stream(request.signal), {
          headers: { ...headers, 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' },
        })
        const assets = {
          'index.html': 'text/html',
          'app.js': 'text/javascript',
          'common.js': 'text/javascript',
          'sync.js': 'text/javascript',
          'board.js': 'text/javascript',
          'detail.js': 'text/javascript',
          'settings.js': 'text/javascript',
          'usage.js': 'text/javascript',
          'i18n.js': 'text/javascript',
          'style.css': 'text/css',
          'example.js': 'text/javascript',
          'inspect.js': 'text/javascript',
          'space.js': 'text/javascript',
          'space.css': 'text/css',
          'orbit.js': 'text/javascript',
          'replay.js': 'text/javascript',
        }
        if (!Object.hasOwn(assets, key)) return json({ error: 'Unknown resource' }, 404)
        let body = await readFile(new URL('../panel/' + key, import.meta.url), 'utf8')
        if (key === 'index.html') body = body.replace('data-locale=""', `data-locale="${locale() ?? ''}"`)
        const responseHeaders = { ...headers, 'content-type': assets[key] + '; charset=utf-8' }
        if (key === 'index.html' && url.searchParams.get('embed') === '1') {
          responseHeaders['content-security-policy'] = headers['content-security-policy'].replace(
            "frame-ancestors 'none'", "frame-ancestors 'self'",
          )
        }
        return new Response(body, { headers: responseHeaders })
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
        const view = data => Response.json({ locale: locale(), ...data }, {
          headers: { ...headers, 'x-bridge-rev': String(rev), 'x-bridge-active': String(hasActiveWork(state)) },
        })
        if (action === 'projects') return view({ projects: projects(state, settings) })
        if (action === 'usage') return view({
          usage: await api.usage(), priced: Object.keys(settings?.prices ?? {}).length > 0,
        })
        if (action === 'codexHooks') {
          if (!localHookRequest(ctx, request)) {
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
            locale: locale(),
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
        if (action === 'workflow' && !['status', 'cancel', 'resume'].includes(args.action ?? 'status'))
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
