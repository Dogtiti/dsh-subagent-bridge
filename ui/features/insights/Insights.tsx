import { useStudio } from '@/app/context'
import { t } from '@/i18n'
import { folder, modelName, duration } from '@/lib/format'
import { ink, colors } from '@/lib/palette'
import { type Report, summarize } from './usage'
import { Quota } from './components/Quota'
import s from '@/styles/studio.module.css'
import styles from './insights.module.css'

export function Insights({ report: { priced, usage, stats } }: { report: Report }) {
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
        <div className={styles.hero}>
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
        {stats && (
          <div className={styles.metrics}>
            <div>
              <strong>{t('retainedQuality')}</strong>
              <span>{t('firstPass')} {stats.accepted
                ? Math.round(100 * stats.firstPass / stats.accepted) + '% (' + stats.firstPass + '/' + stats.accepted + ')' : '—'}</span>
              <span>{t('reviewsAndRevisions', stats.reviews, stats.revisions)}</span>
              <span>{t('fallbackRate')} {stats.fallbacks ? stats.recovered + '/' + stats.fallbacks : '—'}</span>
            </div>
            <div>
              <strong>{t('sinceStart')}</strong>
              <span>{t('replays', stats.replayHits)}</span>
              {stats.compact && (
                <span>{t('readBytes', stats.compact.count, fmt(stats.compact.fullBytes), fmt(stats.compact.sentBytes))}</span>
              )}
            </div>
          </div>
        )}
        <div className={styles.strip}>
          {models.map(([model, value], i) => (
            <i key={model} title={model + ' · ' + value} style={{ ...ink(colors[i % 6]), flex: value }} />
          ))}
        </div>
        <div className={styles.legend}>
          {models.map(([m, v], i) => (
            <span key={m} title={m} style={ink(colors[i % 6])}>
              <i />
              {name(m)} <small>{g.total ? ((100 * v) / g.total).toFixed(1) : 0}%</small>
            </span>
          ))}
        </div>
        <div className={s.line}>
          <h3>{t('byModel')}</h3>
          <div className={styles.legend}>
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
          <div className={styles.usageRow} key={JSON.stringify([row.model, row.root])}>
            <span title={row.model}>
              <strong>{name(row.model)}</strong>
              <small title={row.root}>
                {folder(row.root)} · {row.model.split('/')[0]}
              </small>
            </span>
            <div className={styles.strip} aria-label={t('usageBar')}>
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
