import { Button } from './components/controls'
import { Picker } from './components/combobox'
import { useState } from 'react'
import { colors, duration, folder, ink, modelName, useStudio } from './shared'
import { t } from './i18n.js'
import s from './studio.module.css'

type Usage = {
  model: string
  root?: string
  cacheReadTokens: number
  cacheWriteTokens: number
  inputTokens: number
  outputTokens: number
  count: number
  totalTokens: number
  durationMs: number
  estimatedCost: number | null
  pricedSubtotal?: number
  unpriced: number
}
export type Report = {
  priced: boolean
  usage: {
    groups: Usage[]
    currency: string
    today: number | null
    todayUnpriced: number
    todayPricedSubtotal?: number
    dailyBudget?: number
  }
}
type Bucket = {
  model: string
  root?: string
  read: number
  input: number
  output: number
  total: number
  count: number
  time: number
  cost: number
  unpriced: number
}
function bucket(model: string, root?: string): Bucket {
  return { model, root, read: 0, input: 0, output: 0, total: 0, count: 0, time: 0, cost: 0, unpriced: 0 }
}
function summarize(groups: Usage[]) {
  const rows = new Map<string, Bucket>(),
    grand = bucket(''),
    models = new Map<string, number>()
  for (const g of groups) {
    const key = JSON.stringify([g.model, g.root])
    const row = rows.get(key) ?? bucket(g.model, g.root)
    rows.set(key, row)
    models.set(g.model, (models.get(g.model) || 0) + g.totalTokens)
    for (const to of [row, grand]) {
      to.count += g.count
      to.time += g.durationMs
      to.total += g.totalTokens
      to.read += g.cacheReadTokens
      to.input += g.inputTokens + g.cacheWriteTokens
      to.output += g.outputTokens
      to.cost += g.estimatedCost ?? g.pricedSubtotal ?? 0
      to.unpriced += g.unpriced
    }
  }
  return {
    grand,
    rows: [...rows.values()].sort((a, b) => b.total - a.total),
    models: [...models].sort((a, b) => b[1] - a[1]),
  }
}
function Quota({ providers }: { providers: string[] }) {
  const [choice, pick] = useState(providers[0]),
    [busy, wait] = useState(false),
    [quota, set] = useState<{ provider: string; windows: { id: string; usedPercent: number }[] }>()
  const { host } = useStudio()
  const provider = providers.includes(choice) ? choice : providers[0]
  const windows = quota?.provider === provider ? quota.windows : undefined
  async function load() {
    wait(true)
    try {
      const result = await fetch('api/usage-panel?provider=' + encodeURIComponent(provider), {
        signal: host.signal,
      })
      const data = result.ok && (await result.json())
      set({ provider, windows: data.configured && data.windows?.length ? data.windows : [] })
    } catch {
      set({ provider, windows: [] })
    } finally {
      wait(false)
    }
  }
  return (
    <div className={s.tools}>
      <Picker
        compact
        label={t('provider')}
        value={provider}
        disabled={busy}
        items={providers.map((value) => ({ value, label: value }))}
        onPick={(value) => {
          pick(value)
          set(undefined)
        }}
      />
      <Button variant="default" disabled={busy} title={t('quota')} onClick={load}>
        {t(busy ? 'checking' : 'checkQuota')}
      </Button>
      {windows && (
        <small>
          {windows.length
            ? windows
                .map((w) =>
                  t(
                    'remaining',
                    t(w.id),
                    Number.isFinite(w.usedPercent) ? Math.max(0, 100 - w.usedPercent).toFixed(1) + '%' : '—',
                  ),
                )
                .join(' · ')
            : t('noQuota')}
        </small>
      )}
    </div>
  )
}
export function Insights({ report: { priced, usage } }: { report: Report }) {
  const { lang } = useStudio()
  const { grand: g, rows, models } = summarize(usage.groups)
  const fmt = (n: number) => n.toLocaleString(lang, { notation: 'compact', maximumFractionDigits: 2 })
  const money = (v: number) => usage.currency + ' ' + v.toLocaleString(lang, { maximumFractionDigits: 6 })
  const unpriced = !usage.today && (!priced || (usage.todayUnpriced > 0 && usage.todayPricedSubtotal == null))
  const providers = [
    ...new Set(
      models.map(([m]) => m.split('/')[0]).filter((p) => /opencode|zai|glm|zhipu|bigmodel/i.test(p)),
    ),
  ]
  const name = (m: string) => (m === '(unknown)' ? t('unknownModel') : modelName(m))
  const rate = g.read + g.input ? ((g.read / (g.read + g.input)) * 100).toFixed(1) + '%' : '—'
  return (
    <div className={s.scroll}>
      <div className={s.sheet}>
        <div className={s.hero}>
          <div>
            {t('totalTokens')}
            <strong>{fmt(g.total)}</strong>
            <small>{t('tokenCount', g.total.toLocaleString(lang))}</small>
          </div>
          <div title={t('cacheHelp')}>
            {t('cacheHit')}
            <strong>{rate}</strong>
            <small>{t('match', fmt(g.read))}</small>
          </div>
          <div>
            {t('runs')}
            <strong>{g.count.toLocaleString(lang)}</strong>
            <small>
              {t('totalTimeLabel')} · {duration(g.time)}
            </small>
          </div>
          {priced && (
            <div title={t('costNote')}>
              {t('dailyCost')}
              <strong>{unpriced ? '—' : money(usage.today ?? usage.todayPricedSubtotal ?? 0)}</strong>
              <small>
                {unpriced
                  ? t('noRateToday')
                  : usage.todayUnpriced
                    ? t('missingPrice', usage.todayUnpriced)
                    : ''}{' '}
                {usage.dailyBudget != null && t('budget', money(usage.dailyBudget))}
              </small>
            </div>
          )}
        </div>
        <div className={s.strip}>
          {models.map(([model, value], i) => (
            <i key={model} title={model + ' · ' + value} style={{ ...ink(colors[i % 6]), flex: value }} />
          ))}
        </div>
        <div className={s.legend}>
          {models.map(([m, v], i) => (
            <span key={m} title={m} style={ink(colors[i % 6])}>
              <i />
              {name(m)} <small>{g.total ? ((100 * v) / g.total).toFixed(1) : 0}%</small>
            </span>
          ))}
        </div>
        <div className={s.line}>
          <h3>{t('byModel')}</h3>
          <div className={s.legend}>
            {['cached', 'fresh', 'generated'].map((k, i) => (
              <span key={k} style={ink(colors[i])}>
                <i />
                {t(k)}
              </span>
            ))}
          </div>
        </div>
        {!rows.length && (
          <div className={s.empty}>
            <h2>{t('noUsage')}</h2>
            <p>{t('noExecutions')}</p>
          </div>
        )}
        {rows.map((row) => (
          <div className={s.usageRow} key={JSON.stringify([row.model, row.root])}>
            <span title={row.model}>
              <strong>{name(row.model)}</strong>
              <small title={row.root}>
                {folder(row.root)} · {row.model.split('/')[0]}
              </small>
            </span>
            <div className={s.strip} aria-label={t('usageBar')}>
              {[row.read, row.input, row.output].map((v, i) => (
                <i
                  key={i}
                  style={{ ...ink(colors[i]), flex: v }}
                  title={t(['cached', 'fresh', 'generated'][i]) + ' · ' + v.toLocaleString(lang)}
                />
              ))}
            </div>
            <span title={row.total.toLocaleString(lang)}>
              {t('compactTokens', fmt(row.total))}<small>{t('historyCount', row.count)}</small>
            </span>
            <time>{duration(row.time)}</time>
            {priced && (
              <span>
                {row.unpriced === row.count ? '—' : money(row.cost)}
                {row.unpriced > 0 && <small>{t('missingPrice', row.unpriced)}</small>}
              </span>
            )}
          </div>
        ))}
        {providers.length > 0 && <Quota providers={providers} />}
      </div>
    </div>
  )
}
