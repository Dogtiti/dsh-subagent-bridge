import { language, locale, setLanguage, setText, t } from './subagent-bridge?asset=i18n.js'
import { $, error, msg, request, time } from './subagent-bridge?asset=common.js'
import { watch } from './subagent-bridge?asset=sync.js'

// The embedded board shares DSH's origin. Use the actual UI language, even
// when the saved locale follows the system. Keep the frame and form state alive.
const host = window.frameElement?.ownerDocument.documentElement
let space
// DSH resolves "system" itself. An absent dark attribute in the frame's
// parent means light, including when the OS prefers dark.
const system = matchMedia('(prefers-color-scheme: dark)')
function syncTheme() {
  const dark = host ? host.ownerDocument.body.hasAttribute('data-ds-dark-theme') : system.matches
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  space?.themeChanged()
}
const themeObserver = new MutationObserver(() => {
  syncTheme()
  if (host?.lang && host.lang !== preference) {
    syncLanguage(host.lang)
    void refresh()
  }
})
function watchTheme() {
  if (host) {
    themeObserver.observe(host, { attributeFilter: ['lang'] })
    themeObserver.observe(host.ownerDocument.body, { attributeFilter: ['data-ds-dark-theme'] })
  } else system.addEventListener('change', syncTheme)
  syncTheme()
}
watchTheme()
window.addEventListener('pagehide', () => {
  themeObserver.disconnect()
  system.removeEventListener('change', syncTheme)
})
window.addEventListener('pageshow', (event) => {
  if (event.persisted) watchTheme()
})
let preference = host?.lang || document.documentElement.dataset.locale || null
const entry = new URLSearchParams(location.search).get('lang')
setLanguage(preference || entry || navigator.language)
document.body.hidden = false

function syncLanguage(next) {
  next = host?.lang || next
  if (next === undefined || next === preference) return
  preference = next
  const current = language(next || navigator.language)
  if (current !== locale) setLanguage(current)
}

// Backdrop events target the dialog too. Both ends of the click must be
// outside so selecting text or dragging a scrollbar cannot dismiss it.
for (const dialog of document.querySelectorAll('dialog')) {
  let pressedOutside = false
  function outside(event) {
    if (event.target !== dialog || event.button !== 0) return false
    const { left, right, top, bottom } = dialog.getBoundingClientRect()
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
  }
  dialog.onpointerdown = (event) => { pressedOutside = outside(event) }
  dialog.onpointercancel = () => { pressedOutside = false }
  dialog.onclick = (event) => {
    if (pressedOutside && outside(event)) dialog.close()
    pressedOutside = false
  }
  dialog.onclose = () => {
    pressedOutside = false
  }
}

const pages = {
  runs: { action: 'board', load: () => import('./subagent-bridge?asset=board.js') },
  space: { action: 'collaboration', load: () => import('./subagent-bridge?asset=space.js') },
  usage: { action: 'usage', load: () => import('./subagent-bridge?asset=usage.js') },
  settings: { action: 'projects', load: () => import('./subagent-bridge?asset=settings.js') },
}
let page, view, detail, revision = 0, loading, pending
const watcher = watch(refresh)
const actions = { navigate, refresh, currentPage: () => page, show }

async function show(args) {
  const from = revision
  try {
    detail ??= await import('./subagent-bridge?asset=detail.js')
    if (from !== revision) return
    detail.connect(actions)
    await detail.show(args)
  } catch (e) {
    error(e)
  }
}
async function navigate(next, workflowId) {
  const id = ++revision
  view?.stop?.()
  view = undefined
  page = next
  for (const tab of document.querySelectorAll('nav button')) {
    const current = tab.dataset.page === next
    $(tab.dataset.page).hidden = !current
    if (current) tab.setAttribute('aria-current', 'page')
    else tab.removeAttribute('aria-current')
  }
  error()
  try {
    const module = await pages[next].load()
    if (id !== revision) return
    if (next === 'space') {
      space ??= module.createSpace({ refreshSpace: refresh, show })
      if (workflowId) space.pick(workflowId)
      view = space
    } else {
      module.connect?.(actions)
      await module.enter?.()
      if (id !== revision) return
      view = module
    }
    await refresh()
  } catch (e) {
    if (id === revision) error(e)
  }
}

// One read at a time per page. A changed revision during a read needs just
// one trailing refresh. A late response cannot overwrite a new selection.
async function refresh() {
  if (!view || document.hidden) return
  const id = revision
  if (loading === id) {
    pending = true
    return
  }
  loading = id
  pending = false
  const workflowId = view.id?.()
  try {
    const response = await request(pages[page].action, { workflowId })
    if (id !== revision || document.hidden || workflowId !== view.id?.()) return
    syncLanguage(response.data.locale)
    view.update(response.data)
    watcher.acknowledge(response)
    await detail?.syncDetail()
    if (id !== revision) return
    const updated = Date.now()
    setText($('sync'), () => t('updated', time(updated)))
    error()
  } catch (e) {
    if (id !== revision) return
    error(e)
    setText($('sync'), msg('disconnected'))
  } finally {
    if (loading === id) {
      loading = undefined
      if (pending) void refresh()
    }
  }
}

for (const tab of document.querySelectorAll('nav button')) tab.onclick = () => navigate(tab.dataset.page)
$('refresh').onclick = () => view ? refresh() : navigate(page)
function resume() {
  if (document.hidden) return watcher.stop()
  watcher.start()
  void refresh()
}
document.addEventListener('visibilitychange', resume)
window.addEventListener('pagehide', watcher.stop)
window.addEventListener('pageshow', event => { if (event.persisted) resume() })
if (!document.hidden) watcher.start()
void navigate('runs')
