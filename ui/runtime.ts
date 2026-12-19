import { watch } from './sync.js'
import { language, setLanguage, type Issue } from './i18n.js'

export const path = 'api/subagent-bridge'
type Snapshot = { ids?: string[]; archivedSessionIds?: string[]; phase?: string; state?: string }
type Services = {
  slots: {
    register(options: object, render: React.ComponentType<{ size: number }>): () => void
    inject(name: string, register: () => () => void): () => void
  }
  sessions: { list: { getSnapshot(): Snapshot } }
  workspaces: { list: { getSnapshot(): Snapshot } }
  uiWorkspace: { openSession(id: string): void }
  locale: { getSnapshot(): { active: string }; subscribe(cb: () => void): () => void }
  theme: { getTheme(): { active?: { id?: string; mode?: string } } }
}
export interface Host {
  effect(init: () => () => void, label: string): void
  slots: Services['slots']
  get<K extends keyof Services>(key: K): Services[K] | undefined
  on(name: string, listener: () => void): () => void
}

export async function request<T>(action: string, args?: object, signal?: AbortSignal) {
  const res = await fetch(path, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-bridge-panel': '1' },
    body: JSON.stringify({ action, args }),
  })
  const data = await res.json()
  if (!res.ok) {
    const error = new PanelError(data.error)
    if (data.code) error.diagnostic = { code: data.code, params: data.params }
    throw error
  }
  return {
    data: data as T,
    build: res.headers.get('x-bridge-build'),
    installed: res.headers.get('x-bridge-installed'),
    rev: Number(res.headers.get('x-bridge-rev')),
    active: res.headers.get('x-bridge-active') === 'true',
    flowActive: res.headers.get('x-bridge-flow') === 'true',
  }
}
export const call = async <T>(action: string, args?: object, signal?: AbortSignal) =>
  (await request<T>(action, args, signal)).data

class PanelError extends Error {
  diagnostic?: Issue['diagnostic']
}

export function asIssue(error: unknown): Issue | 'requestFailed' {
  if (!(error instanceof Error) || !error.message) return 'requestFailed'
  return { issue: error.message, diagnostic: error instanceof PanelError ? error.diagnostic : undefined }
}

// One stream per plugin instance. The sidebar only needs the activity bit.
export function createRuntime(ctx: Host, signal: AbortSignal) {
  const listeners = new Set<() => void>()
  const locale = ctx.get('locale')
  function appearance() {
    const theme = ctx.get('theme')?.getTheme?.()?.active
    const lang = language(locale?.getSnapshot?.()?.active || document.documentElement.lang || navigator.language)
    setLanguage(lang)
    return {
      lang,
      dark: document.body.hasAttribute('data-ds-dark-theme') || (theme?.mode ?? theme?.id) === 'dark',
    }
  }
  let state = { ...appearance(), status: 'connecting', flowActive: false }
  function update(part: Partial<typeof state>) {
    state = { ...state, ...part }
    listeners.forEach((fn) => fn())
  }
  const theme = () => update(appearance())
  const observer = new MutationObserver(theme)
  observer.observe(document.body, { attributeFilter: ['data-ds-dark-theme'] })
  observer.observe(document.documentElement, { attributeFilter: ['lang'] })
  const offLocale = locale?.subscribe?.(theme)
  const offTheme = ctx.on('theme/change', theme)
  let current: (() => void) | undefined
  let idleRead = 0
  const stream = watch(refresh, path, (status) => update({ status }), (flowActive: boolean) => {
    if (current) return false
    idleRead++ // Ignore an older bootstrap read that finishes after this frame.
    if (flowActive !== state.flowActive) update({ flowActive })
    return true
  })
  function acknowledge(snapshot: { rev: number; active: boolean; flowActive: boolean }) {
    if (signal.aborted) return
    if (snapshot.flowActive !== state.flowActive) update({ flowActive: snapshot.flowActive })
    stream.acknowledge(snapshot)
  }
  function refresh() {
    if (document.hidden || signal.aborted) return
    if (current) return current()
    const id = ++idleRead
    void fetch(path + '?asset=rev', { signal })
      .then((r) => r.ok && r.json())
      .then((snapshot) => {
        if (snapshot && id === idleRead) acknowledge(snapshot)
      })
      .catch(() => {})
  }
  function resume() {
    idleRead++
    if (document.hidden) return stream.stop()
    stream.start()
    refresh()
  }
  document.addEventListener('visibilitychange', resume, { signal })
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      offTheme?.()
      offLocale?.()
      listeners.clear()
      stream.stop()
    },
    { once: true },
  )
  resume()
  return {
    signal,
    refresh,
    acknowledge,
    snapshot: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    activate(read: () => void) {
      idleRead++
      current = read
      refresh()
      return () => {
        if (current === read) current = undefined
      }
    },
    session(id?: string, open = false) {
      if (!id || signal.aborted) return false
      const workspace = ctx.get('uiWorkspace')
      const sessions = ctx.get('sessions')?.list?.getSnapshot?.()
      const workspaces = ctx.get('workspaces')?.list?.getSnapshot?.()
      if (
        !workspace?.openSession ||
        !sessions?.ids?.includes(id) ||
        !workspaces ||
        workspaces.state === 'error' ||
        workspaces.phase === 'pending' ||
        sessions.phase === 'pending' ||
        workspaces.archivedSessionIds?.includes(id)
      )
        return false
      if (open) workspace.openSession(id)
      return true
    },
  }
}
export type Runtime = ReturnType<typeof createRuntime>
