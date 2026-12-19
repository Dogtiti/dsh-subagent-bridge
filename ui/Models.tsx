import { Button, Segments } from './components/controls'
import { Picker, CommandList, type Option } from './components/combobox'
import { useState } from 'react'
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
type Props = {
  role: string
  initial: Route
  catalog: string[]
  close: () => void
  apply: (value: Route) => void
}
export function Models({ role, initial, catalog, close, apply }: Props) {
  const [draft, set] = useState(initial),
    [query, search] = useState('')
  const [tab, switchTab] = useState<'pool' | 'fallback'>('pool')
  const planning = role === 'planning'
  const list = draft[tab]
  const needsPrimary = !draft.pool.length && !!draft.fallback.length
  function update(items: Candidate[]) {
    set({ ...draft, [tab]: items })
  }
  const q = query.trim()
  const choices = catalog.filter((m) => m.toLowerCase().includes(q.toLowerCase()))
  if (/^[^/\s]+\/\S+$/.test(q) && !catalog.includes(q)) choices.unshift(q)
  // Selected models are already shown in the pool. Only offer additions
  // here so automatic keyboard highlighting never lands on a duplicate.
  const options: Option[] = choices
    .filter((model) => !list.some((c) => c.model === model))
    .map((model) => ({
      value: model,
      group: model.split('/')[0],
      label: catalog.includes(model) ? modelName(model) : t('useModel', model),
      disabled: list.length >= 32,
    }))
  if (planning && ('codex ' + t('caller')).toLowerCase().includes(q.toLowerCase()))
    options.unshift({ value: 'caller', label: t('caller'), selected: !list.length })

  function choose(model: string) {
    update(model === 'caller' ? [] : planning ? [{ model }] : [...list, { model }])
    search('')
  }
  return (
    <Modal title={t(role)} close={close}>
      <div className={s.spotlight}>
        <CommandList
          label={t('findModel')}
          items={options}
          query={query}
          search={search}
          filter={false}
          onPick={choose}
        />
      </div>
      {!planning && (
        <div className={s.line}>
          <Segments
            label={t('modelPool')}
            value={tab}
            onChange={switchTab}
            items={(['pool', 'fallback'] as const).map((id) => ({
              id,
              label: t(id === 'pool' ? 'candidates' : 'reserves') + ' ' + draft[id].length,
            }))}
          />
          {draft.pool.length > 1 && (
            <Picker
              compact
              label={t('strategy')}
              value={draft.strategy}
              onPick={(strategy) => set({ ...draft, strategy: strategy as Route['strategy'] })}
              items={['round_robin', 'random'].map((value) => ({ value, label: t(value) }))}
            />
          )}
        </div>
      )}
      <div className={s.selection}>
        {list.map((m, i) => (
          <div className={s.line} key={m.model + i}>
            <span title={m.model}>{m.model}</span>
            <Picker
              compact
              label={t('effort')}
              value={m.reasoningEffort ?? ''}
              items={[...new Set([...efforts, m.reasoningEffort ?? ''])].map((value) => ({
                value,
                label: t(value || 'defaultEffort'),
              }))}
              onPick={(v) =>
                update(
                  list.map((item, j) =>
                    j !== i ? item : { model: m.model, reasoningEffort: v || undefined },
                  ),
                )
              }
            />
            <Button
              size="icon"
              aria-label={t('remove')}
              onClick={() => update(list.filter((_, j) => j !== i))}
            >
              <Icon name="close" />
            </Button>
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
      {needsPrimary && <p role="status" className={s.notice}>{t('needExecutor')}</p>}
      <footer>
        {role !== 'execution' && <Button onClick={() => apply(normalize())}>{t('inherit')}</Button>}
        <span className={s.spacer} />
        <Button onClick={close}>{t('discard')}</Button>
        <Button
          variant="default"
          disabled={needsPrimary}
          onClick={() => apply(draft)}
        >
          {t('applyEdit')}
        </Button>
      </footer>
    </Modal>
  )
}
