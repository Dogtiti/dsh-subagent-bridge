import { useEffect, useState } from 'react'
import { useStudio } from '@/app/context'
import { diagnostic, t } from '@/i18n'
import { duration, stageName } from '@/lib/format'
import { ink } from '@/lib/palette'
import { Button } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import { Status } from '@/components/common/Status'
import type { Actions } from '../hooks/useReplies'
import { Checks } from './Checks'
import { QuestionForm } from './QuestionForm'
import { label, role } from '../agents'
import type { Agent } from '../../../../shared/collaboration.js'
import s from '@/styles/studio.module.css'
import c from '../live.module.css'

export function AgentCard({
  scene,
  agent: a,
  index,
  reply,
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
  const files = a.files?.join(', ')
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
          <strong>{label(a)}</strong>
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
        {(a.files || a.dependsOn?.length) && (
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
                {files || (a.fileCount ? '—' : t('noWrites'))}
                {a.fileCount! > a.files.length && ' +' + (a.fileCount! - a.files.length)}
              </div>
            )}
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
        <Checks checks={a.checks} />
        {a.attention?.issue && <p className={s.error}>{diagnostic(a.attention)}</p>}
        {a.route && (
          <Button size="compact" variant="secondary" onClick={() => route(a.route!, scene.project)}>
            {t('routeFix')} <Icon name="arrow" size={13} />
          </Button>
        )}
        {a.prompt && !replay && !scene.sample
          ? <QuestionForm reply={reply} prompt={a.prompt} />
          : a.attention?.questions?.map((q, i) => <p key={i}>{q}</p>)}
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
            size="icon"
            title={t('orbits')}
            aria-label={t('orbits') + ' · ' + label(a)}
            onClick={() => inspect(index)}
          >
            <Icon name="space" />
          </Button>
        )}
        {sessionId && !scene.sample && (
          <Button
            variant={close ? 'default' : 'ghost'}
            size="compact"
            disabled={!host.session(sessionId)}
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
