import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type CSSProperties } from 'react'
import type { Runtime } from './runtime'
import { t } from './i18n.js'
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

const paths = {
  space:
    'M18 5C15 2 4 9 3 14c-1 5 7 4 13-1s6-11 2-8ZM8 3c-5-3-5 6 0 12s13 8 11 2M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  tasks: 'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',
  roles: 'M12 8v4H5v4m7-4h7v4M9 2h6v6H9zM2 16h6v6H2zm14 0h6v6h-6z',
  usage: 'M4 19v-6m5 6V7m5 12V4m5 15V9',
  planning: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  execution: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3m7 4h-3m3 6h-3M9 19v3m6-3v3M2 9h3m-3 6h3',
  coding: 'm7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18',
  ui: 'M3 4h18v16H3zM3 9h18M9 9v11',
  documentation: 'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4',
  review: 'M12 2c3 3 6 3 8 4v6c0 4-4 8-8 10-4-2-8-6-8-10V6c2-1 5-1 8-4ZM8 12l3 3 5-6',
  complex: 'M12 2 22 12 12 22 2 12zM9 12l3-3 3 3-3 3z',
  research: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  rules: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  folder: 'M2 5h7l2 2h11v13H2zM2 10h20',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm4 12 5 5 11-11',
  play: 'M6 4v16l14-8z',
  pause: 'M8 5v14m8-14v14',
  back: 'M8 5 3 10l5 5M3 10h11a6 6 0 0 1 0 12',
  refresh: 'M20 10A8 8 0 1 0 18 18M20 4v6h-6',
  down: 'm6 9 6 6 6-6',
  arrow: 'M6 18 18 6H7m11 0v11',
}
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={paths[name as keyof typeof paths] || paths.execution} />
    </svg>
  )
}
export function Modal({
  title,
  children,
  close,
  drawer = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  drawer?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null),
    outside = useRef(false)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={drawer ? s.drawer : s.modal}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onPointerDown={(e) => {
        outside.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (outside.current && e.target === e.currentTarget) close()
      }}
    >
      <section>
        <header className={s.line}>
          <strong>{title}</strong>
          <button aria-label={t('dismiss')} onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  )
}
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
    <button
      className={s.primary}
      disabled={!ok}
      title={ok ? t('openChat') : t('noSession')}
      onClick={(e) => {
        if (!host.session(id, true)) {
          e.currentTarget.disabled = true
          e.currentTarget.title = t('unavailableChat')
        }
      }}
    >
      {name || t('openChat')} ↗
    </button>
  )
}
