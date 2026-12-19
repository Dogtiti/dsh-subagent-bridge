import { Button } from './components/controls'
import { Icon } from './components/Icon'
import { createContext, useContext, useState, type CSSProperties } from 'react'
import type { Runtime } from './runtime'
import { diagnostic, t, type Issue } from './i18n.js'
import s from './studio.module.css'

export const Context = createContext<{
  host: Runtime
  dark: boolean
  lang: string
  revision: number
  go: (id: string) => void
  detail: (target: Target) => void
}>(null!)
export type Target = { workflowId?: string; operationId?: string }
export const useStudio = () => useContext(Context)
// Resolve the current label during render, including errors already on screen
// when DSH changes language. Never retry a failed operation just to translate it.
export function useFailure() {
  const [value, set] = useState<Issue | 'requestFailed' | 'needDefaultExecutor'>()
  return [typeof value === 'string' ? t(value) : value && diagnostic(value), set] as const
}

export const colors = ['#15b397', '#9369eb', '#ed9c43', '#499fea', '#df708f', '#549c69']
export const ink = (color: string) => ({ '--tone': color }) as CSSProperties
export function tone(state: string) {
  if (['blocked', 'failed', 'uncertain', 'errored', 'rejected', 'revise', 'suggest'].includes(state))
    return '#ed636a'
  if (['awaiting_review', 'waiting', 'paused'].includes(state)) return '#e8a035'
  if (['running', 'accepted', 'dispatching', 'queued'].includes(state)) return '#518df3'
  if (state === 'completed') return '#1aaf79'
  return '#9198a3'
}
export const folder = (path?: string) =>
  !path || path === '(default)' ? t('defaultProject') : path.split(/[/\\]/).filter(Boolean).pop() || path
export function projectOption(path: string) {
  const name = folder(path)
  return { value: path, label: name, detail: path !== '(default)' && path !== name ? path : undefined }
}
export const modelName = (model: string) => model.slice(model.indexOf('/') + 1)
export const duration = (ms?: number) =>
  ms == null
    ? '—'
    : ms < 60000
      ? t('seconds', Math.round(ms / 100) / 10)
      : ms < 3600000
        ? t('minutes', Math.floor(ms / 60000), Math.floor(ms / 1000) % 60)
        : t('hours', Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60)
export const stageName = (v: string) =>
  t(v === 'independent' ? 'independentReview' : v === 'caller' ? 'main' : v === 'review' ? 'approval' : v)

export { Icon } from './components/Icon'
export { Modal } from './components/dialog'

export function Status({ value }: { value: string }) {
  return (
    <span className={s.status} style={ink(tone(value))}>
      <i />
      {t(value)}
    </span>
  )
}
export function Chat({ id, name }: { id: string; name?: string }) {
  const { host } = useStudio()
  const ok = host.session(id)
  return (
    <Button
      variant="default"
      disabled={!ok}
      title={ok ? t('openChat') : t('noSession')}
      onClick={(e) => {
        if (!host.session(id, true)) {
          e.currentTarget.setAttribute('disabled', '')
          e.currentTarget.title = t('unavailableChat')
        }
      }}
    >
      {name || t('openChat')} <Icon name="arrow" />
    </Button>
  )
}
