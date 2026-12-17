import { readFile } from 'node:fs/promises'

// The Host's authenticated owner-only fetch channel serves both the page and
// its small allowlist of actions. Never expose the MCP endpoint or token here.
export function dashboardRoute(ctx, api, ready) {
  // Desktop may open the panel in another browser. Cache only the language
  // and invalidate it when DSH changes the preference, not on every refresh.
  let preference
  ctx.on?.('settings/document-updated', (ns) => {
    if (ns === 'locale') preference = undefined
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
        const assets = {
          'index.html': 'text/html',
          'app.js': 'text/javascript',
          'i18n.js': 'text/javascript',
          'style.css': 'text/css',
        }
        if (!Object.hasOwn(assets, key)) return json({ error: 'Unknown resource' }, 404)
        let body = await readFile(new URL('../panel/' + key, import.meta.url), 'utf8')
        if (key === 'index.html') body = body.replace('data-locale=""', `data-locale="${locale() ?? ''}"`)
        return new Response(body, { headers: { ...headers, 'content-type': assets[key] + '; charset=utf-8' } })
      }
      if (
        request.method !== 'POST' ||
        request.headers.get('x-bridge-panel') !== '1' ||
        request.headers.get('sec-fetch-site') === 'cross-site'
      )
        return json({ error: 'Forbidden' }, 403)
      try {
        const { action, args = {} } = await request.json()
        if (action === 'codexHooks') {
          // DSH adapts the request URL to dsh.internal. Compare the original Host and Origin.
          const origin = request.headers.get('origin')
          const host = request.headers.get('host')
          if (
            !host ||
            !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) ||
            !['http://' + host, 'https://' + host].includes(origin) ||
            (request.headers.get('sec-fetch-site') ?? 'same-origin') !== 'same-origin'
          ) {
            return json({ error: '请从本机 DSH 打开面板配置 Codex Hook。' }, 403)
          }
          if (args.action !== 'status' && args.confirm !== true) return json({ error: '请确认 Hook 操作。' }, 400)
          return json(await api.codexHooks(args.action))
        }
        if (action === 'snapshot')
          return json({
            locale: locale(),
            workers: await api.listWorkers({ limit: 200 }),
            workflows: await api.workflow({}),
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
        if (!['policy', 'configure', 'result', 'logs', 'cancel', 'workflow', 'status'].includes(action))
          return json({ error: 'Unknown action' }, 400)
        return json(await api[action](args))
      } catch (error) {
        return json({ error: error.message }, 400)
      }
    },
  }
}
