import { diagnostic, reviewLabel, t } from '@/i18n'
import { Button } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import { useStudio } from '@/app/context'
import { Markdown } from '@/components/common/Markdown'
import { Checks } from './Checks'
import { type Actions, label } from '../agents'
import c from '../live.module.css'

export function Delivery({ scene, inspect, close }: Actions & { close?: () => void }) {
  const { observed, report, decision } = scene.delivery ?? { observed: [] }
  const { host } = useStudio()
  const session = !scene.sample && report?.sessionId
  const reviewChat = session && host.session(session) && (
    <Button size="compact" variant="secondary" onClick={() => host.session(session, true)}>
      {t('reviewChat')} <Icon name="arrow" size={13} />
    </Button>
  )
  const candidate =
    report?.task ??
    scene.agents.find((a) => a.status === 'blocked')?.name ??
    scene.agents.find((a) => a.name && scene.agents.some((b) => b.dependsOn?.includes(a.name!)))?.name
  const index = candidate ? scene.agents.findIndex((a) => a.name === candidate) : -1
  const verdict = report && reviewLabel(report.verdict)
  const status = decision
    ? t('handAccept')
    : report && report.verdict !== 'accept'
      ? verdict
      : t(scene.status)
  const prose =
    report &&
    (report.verdict === 'blocked' ? (
      <p>{diagnostic({ issue: report.text, diagnostic: report.diagnostic })}</p>
    ) : (
      <Markdown review text={report.text} />
    ))
  return (
    <section className={c.delivery} data-delivery="">
      <div className={c.heading}>
        <strong>
          <Icon name="complex" size={15} />
          {t('delivery')}
        </strong>
        <span
          className={c.pill}
          data-state={decision?.verdict ?? (report && report.verdict !== 'accept' ? report.verdict : scene.status)}
        >
          {status}
        </span>
        {close && (
          <Button aria-label={t('dismiss')} size="icon" onClick={close}>
            <Icon name="close" />
          </Button>
        )}
        {index >= 0 && !decision && !scene.batch && (
          <Button size="compact" onClick={() => inspect(index, true)}>
            {candidate} · {t('impact')} <Icon name="arrow" size={13} />
          </Button>
        )}
      </div>
      <div className={c.sources}>
        <div>
          <small>{t('evidence')}</small>
          {observed.map(({ agent, checks, count, changes }, i) => (
            <div className={c.evidence} key={i}>
              <b>
                {label(scene.agents.find((a) => (a.name ?? a.role) === agent) ?? { name: agent, status: '' })}
              </b>
              <Checks checks={checks} />
              {!!count && <code title={changes?.join(', ')}>{t('changedFiles', count)}</code>}
            </div>
          ))}
          {!observed.length && t('waitingEvidence')}
        </div>
        {decision ? (
          <div>
            <small>{t('decision')}</small>
            <Markdown text={decision.text} />
          </div>
        ) : (
          report && (
            <div>
              <div className={c.reportTitle}>
                <small>{t('reporting')}{status !== verdict && ' · ' + verdict}</small>
                {reviewChat}
              </div>
              {prose}
            </div>
          )
        )}
        {decision && report && (
          <details>
            <summary>
              {t('reporting')} · {verdict}
              <span>{t('showReport')}</span>
              <span>{t('hideReport')}</span>
            </summary>
            <div>{reviewChat}{prose}</div>
          </details>
        )}
      </div>
    </section>
  )
}
