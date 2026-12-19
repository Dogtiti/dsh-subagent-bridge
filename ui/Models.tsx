import { useRef, useState } from 'react'
import { Icon, Modal, modelName } from './shared'
import { t } from './i18n.js'
import s from './studio.module.css'

type Candidate = { model: string; reasoningEffort?: string }
export type Route = { pool: Candidate[]; fallback: Candidate[]; strategy: 'random' | 'round_robin' }
type Entry = string | Candidate
type Spec = Entry | Entry[] | { pool: Entry[]; fallback?: Entry[]; strategy?: Route['strategy'] }
export type Profile = {
  planner: 'caller' | Candidate
  executor?: Route
  routes: Record<string, Route>
  mode: string
  concurrency: number
  maxRevisions: number
  independentReview: boolean
  escalate: boolean
}
export type Policy = Omit<Profile, 'planner' | 'executor' | 'routes'> & {
  planner?: Entry
  executor?: Spec
  routes: Record<string, Spec>
}

const candidate = (c: Entry) => (typeof c === 'string' ? { model: c } : c)
export function normalize(spec?: Spec): Route {
  const r = !spec
    ? { pool: [] }
    : Array.isArray(spec)
      ? { pool: spec }
      : typeof spec === 'object' && 'pool' in spec
        ? spec
        : { pool: [spec] }
  return {
    pool: r.pool.map(candidate),
    fallback: (r.fallback ?? []).map(candidate),
    strategy: r.strategy ?? 'round_robin',
  }
}
export function profile(p: Policy): Profile {
  return {
    ...p,
    planner: !p.planner || p.planner === 'caller' ? 'caller' : candidate(p.planner),
    executor: p.executor ? normalize(p.executor) : undefined,
    routes: Object.fromEntries(Object.entries(p.routes).map(([k, v]) => [k, normalize(v)])),
  }
}
const efforts = ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
type Props = { role: string; initial: Route; catalog: string[]; close: () => void; apply: (value: Route) => void }
export function Models({ role, initial, catalog, close, apply }: Props) {
  const [draft, set] = useState(initial),
    [query, search] = useState('')
  const [tab, switchTab] = useState<'pool' | 'fallback'>('pool')
  const planning = role === 'planning'
  const list = draft[tab],
    input = useRef<HTMLInputElement>(null)
  function update(items: Candidate[]) {
    set({ ...draft, [tab]: items })
  }
  const q = query.trim()
  const choices = catalog.filter((m) => m.toLowerCase().includes(q.toLowerCase()))
  if (/^[^/\s]+\/\S+$/.test(q) && !catalog.includes(q)) choices.unshift(q)
  function choose(model: string) {
    update(planning ? [{ model }] : [...list, { model }])
    search('')
    input.current?.focus()
  }
  return (
    <Modal title={t(role)} close={close}>
      <div
        className={s.spotlight}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && !['ArrowUp', 'ArrowDown'].includes(e.key)) return
          const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
          if (e.key === 'Enter') {
            if (e.target === input.current && q) {
              e.preventDefault()
              buttons[0]?.click()
            }
            return
          }
          e.preventDefault()
          const idx = buttons.indexOf(e.target as HTMLButtonElement)
          const next = idx + (e.key === 'ArrowDown' ? 1 : -1)
          ;(buttons[next] || input.current)?.focus()
        }}
      >
        <label className={s.search}>
          <Icon name="research" />
          <input
            autoFocus
            ref={input}
            type="search"
            aria-label={t('findModel')}
            placeholder={t('findModel')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className={s.choices}>
          {planning && (!q || ('codex ' + t('caller')).toLowerCase().includes(q.toLowerCase())) && (
            <button onClick={() => update([])}>
              {t('caller')}
              {!list.length && <Icon name="check" />}
            </button>
          )}
          {choices.map((m, i) => {
            const provider = m.split('/')[0],
              picked = list.some((x) => x.model === m)
            return (
              <div key={m}>
                {provider !== choices[i - 1]?.split('/')[0] && <small>{provider}</small>}
                <button title={m} aria-label={m} disabled={picked || list.length >= 32} onClick={() => choose(m)}>
                  {catalog.includes(m) ? modelName(m) : t('useModel', m)}
                  {picked ? <Icon name="check" /> : <span>+</span>}
                </button>
              </div>
            )
          })}
        </div>
      </div>
      {!planning && (
        <div className={s.line}>
          <div className={s.segment}>
            {(['pool', 'fallback'] as const).map((key) => (
              <button key={key} aria-pressed={tab === key} onClick={() => switchTab(key)}>
                {t(key === 'pool' ? 'candidates' : 'reserves')} {draft[key].length}
              </button>
            ))}
          </div>
          {draft.pool.length > 1 && (
            <select
              value={draft.strategy}
              aria-label={t('strategy')}
              onChange={(e) => set({ ...draft, strategy: e.target.value as Route['strategy'] })}
            >
              {['round_robin', 'random'].map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <div className={s.selection}>
        {list.map((m, i) => (
          <div className={s.line} key={m.model + i}>
            <span title={m.model}>{m.model}</span>
            <select
              aria-label={t('effort')}
              value={m.reasoningEffort ?? ''}
              onChange={(e) =>
                update(
                  list.map((v, j) =>
                    j !== i ? v : { model: m.model, reasoningEffort: e.target.value || undefined },
                  ),
                )
              }
            >
              {[...new Set([...efforts, m.reasoningEffort ?? ''])].map((v) => (
                <option value={v} key={v}>
                  {t(v || 'defaultEffort')}
                </option>
              ))}
            </select>
            <button aria-label={t('remove')} onClick={() => update(list.filter((_, j) => j !== i))}>
              <Icon name="close" />
            </button>
          </div>
        ))}
        {!list.length && (
          <small>
            {t(
              planning
                ? 'caller'
                : tab === 'fallback'
                  ? 'fallback'
                  : role === 'execution'
                    ? 'executionHelp'
                    : 'routeHint',
            )}
          </small>
        )}
      </div>
      <footer>
        {role !== 'execution' && <button onClick={() => apply(normalize())}>{t('inherit')}</button>}
        <span className={s.spacer} />
        <button onClick={close}>{t('discard')}</button>
        <button
          className={s.primary}
          disabled={!draft.pool.length && !!draft.fallback.length}
          onClick={() => apply(draft)}
        >
          {t('applyEdit')}
        </button>
      </footer>
    </Modal>
  )
}
