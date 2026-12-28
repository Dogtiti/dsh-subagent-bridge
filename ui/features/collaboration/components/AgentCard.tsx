import { useEffect, useState } from 'react'
import { useStudio } from '@/app/context'
import { diagnostic, reviewLabel, t } from '@/i18n'
import { duration, stageName } from '@/lib/format'
import { ink } from '@/lib/palette'
import { Button } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import { Status } from '@/components/common/Status'
import { Checks } from './Checks'
import { type Actions, label, role, upstream } from '../agents'
import { revisionImpact } from '../replay'
import type { Agent } from '../../../../shared/collaboration.js'
import s from '@/styles/studio.module.css'
import c from '../live.module.css'

export function AgentCard({
  scene,
  agent: a,
  index,
  inspect,
  close,
  preview,
  replay,
  changed,
}: Actions & {
  agent: Agent
  index: number
  close?: () => void
  preview?: string[]
  replay?: boolean
  changed?: boolean
}) {
  const { host, route, lang } = useStudio()
  const { startedAt, sessionId, durationMs, tokens } = a.attempt ?? {}
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!startedAt) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [startedAt])
  const rows = a.activities?.slice(close ? -8 : -4)
  const report = !replay && a.role === 'independent' && scene.delivery?.report
  const completed =
    !replay &&
    !a.role &&
    a.status === 'completed' &&
    scene.events.some((e) => e.index === index && e.kind === 'finish' && e.status === 'completed')
  const revisions = completed
    ? scene.events.filter(
        (e) => e.kind === 'revise' && e.task && revisionImpact(scene.agents, e.task, scene.batch).has(index),
      ).length
    : 0
  const path =
    close &&
    !rows?.length &&
    !preview &&
    [
      upstream(scene.agents, a)
        .map((i) =>
          i < 0
            ? t(scene.caller ? 'handOwner' : scene.batch ? 'handBatch' : 'handLead')
            : label(scene.agents[i]),
        )
        .join(' · '),
      label(a),
      scene.agents
        .filter((b) => upstream(scene.agents, b).includes(index))
        .map(label)
        .join(' · '),
    ]
      .filter(Boolean)
      .join(' → ')
  return (
    <article
      className={c.tile}
      style={ink(role(a, index))}
      data-agent={a.key ?? index}
      data-changed={changed}
    >
      <div className={c.identity}>
        <i>
          <Icon name={a.role ? 'review' : a.type || 'coding'} size={19} />
        </i>
        <div>
          <strong title={label(a)}>
            {label(a)}
            {a.role === 'independent' ? <em>{t('readReview')}</em> : a.model && a.type && <em>{stageName(a.type)}</em>}
          </strong>
          <small>{a.model || stageName(a.type || a.status)}</small>
        </div>
        <Status value={a.status} />
        {close && (
          <Button size="icon" aria-label={t('dismiss')} onClick={close}>
            <Icon name="close" />
          </Button>
        )}
      </div>
      <div className={c.body}>
        {(a.files || !!a.dependsOn?.length) && (
          <div className={c.scope}>
            {!!a.dependsOn?.length && (
              <div>
                <small>{t('needs')}</small>
                {a.dependsOn.join(' · ')}
              </div>
            )}
            {a.files && (
              <div>
                <small>{t('inScope')}</small>
                <span>
                  {a.files.length
                    ? a.files.map((file) => <code key={file}>{file}</code>)
                    : a.fileCount
                      ? '—'
                      : t('noWrites')}
                </span>
                {a.fileCount! > a.files.length && ' +' + (a.fileCount! - a.files.length)}
              </div>
            )}
          </div>
        )}
        {completed && <div>{revisions ? t('reworked', revisions) : t('firstRound')}</div>}
        {report && (
          <div>
            <span className={c.pill} data-state={report.verdict}>
              {reviewLabel(report.verdict)}
            </span>
          </div>
        )}
        {path && (
          <div>
            <small>{t('flowPath')}</small>
            <p>{path}</p>
          </div>
        )}
        {!!rows?.length && (
          <div className={c.log} aria-label={t('activityLog')}>
            {rows.map((r) => (
              <div key={r.seq} data-kind={r.kind} title={r.file}>
                <b>{r.kind}</b>
                <code>{r.file || r.runner || '—'}</code>
                {r.status === 'returned' || r.status === 'passed' ? (
                  <span aria-label={t(r.status)}>
                    <Icon name="check" size={13} />
                  </span>
                ) : (
                  <small data-failed={r.status === 'failed'}>{t(r.status)}</small>
                )}
              </div>
            ))}
          </div>
        )}
        {!rows?.length && a.activity && <small>{t(a.activity)}</small>}
        {a.attempt?.scopeWarning && <p className={s.error}>{t(a.attempt.scopeWarning)}</p>}
        <Checks checks={a.checks} />
        {a.attention?.issue && <p className={s.error}>{diagnostic(a.attention)}</p>}
        {a.route && (
          <Button size="compact" variant="secondary" onClick={() => route(a.route!, scene.project)}>
            {t('routeFix')} <Icon name="arrow" size={13} />
          </Button>
        )}
        {!replay && !!a.attention?.questions?.length && (
          <div className={c.decision} data-decision="">
            {a.attention.questions.map((q, i) => (
              <p key={i}>{q}</p>
            ))}
            <small>{t('askHint')}</small>
          </div>
        )}
        {preview && (
          <div className={c.preview}>
            <strong>{t('downstream')}</strong>
            <p>{preview.join(' · ') || t('noDownstream')}</p>
          </div>
        )}
        {!replay &&
          !preview &&
          a.name &&
          !scene.batch &&
          !scene.delivery?.decision &&
          (close || a.status === 'blocked') && (
            <Button size="compact" variant="secondary" onClick={() => inspect(index, true)}>
              <Icon name="back" size={13} />
              {t('impact')}
            </Button>
          )}
      </div>
      <footer>
        <small>
          {duration(startedAt ? Math.max(0, now - startedAt) : durationMs)} ·{' '}
          {t('compactTokens', tokens?.toLocaleString(lang) ?? '—')}
        </small>
        <span className={s.spacer} />
        {!close && (
          <Button
            size="compact"
            variant="secondary"
            aria-label={t('locateOrbit') + ' · ' + label(a)}
            onClick={() => inspect(index)}
          >
            <Icon name="space" /> {t('locateOrbit')}
          </Button>
        )}
        {sessionId && !scene.sample && host.session(sessionId) && (
          <Button
            variant={close ? 'default' : 'ghost'}
            size="compact"
            onClick={() => host.session(sessionId, true)}
          >
            {t('openChat')}
            <Icon name="arrow" size={13} />
          </Button>
        )}
      </footer>
    </article>
  )
}
