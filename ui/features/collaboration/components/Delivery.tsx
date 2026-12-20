import { diagnostic, reviewLabel, t } from '@/i18n'
import { Button } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import { Markdown } from '@/components/common/Markdown'
import type { Actions } from '../hooks/useReplies'
import { Checks } from './Checks'
import { label } from '../agents'
import s from '@/styles/studio.module.css'
import c from '../live.module.css'

export function Delivery({ scene, inspect }: Pick<Actions, 'scene' | 'inspect'>) {
  const { observed, report, decision } = scene.delivery ?? { observed: [] }
  const candidate =
    report?.task ??
    scene.agents.find((a) => a.status === 'blocked')?.name ??
    scene.agents.find((a) => a.name && scene.agents.some((b) => b.dependsOn?.includes(a.name!)))?.name
  const index = candidate ? scene.agents.findIndex((a) => a.name === candidate) : -1
  return (
    <section className={c.delivery} data-delivery="">
      <div className={s.line}>
        <strong>
          <Icon name="complex" size={15} />
          {t('delivery')}
        </strong>
        {index >= 0 && !decision && !scene.batch && (
          <Button size="compact" onClick={() => inspect(index, true)}>
            {candidate} · {t('impact')} <Icon name="arrow" size={13} />
          </Button>
        )}
      </div>
      <div className={c.sources}>
        <div>
          <small>{t('evidence')}</small>
          {observed.map(({ agent, checks, changes, count }, i) => (
            <div key={i}>
              <b>
                {label(scene.agents.find((a) => (a.name ?? a.role) === agent) ?? { name: agent, status: '' })}
              </b>
              <Checks checks={checks} />
              {!!changes?.length && (
                <p>
                  {changes.join(' · ')} {count! > changes.length && '+' + (count! - changes.length)}
                </p>
              )}
            </div>
          ))}
          {!observed.length && t('waitingEvidence')}
        </div>
        {!scene.batch && (
          <>
            <div>
              <small>{t('reporting')}</small>
              {report ? (
                <>
                  <b>{reviewLabel(report.verdict)}</b>
                  {report.verdict === 'blocked'
                    ? <p>{diagnostic({ issue: report.text, diagnostic: report.diagnostic })}</p>
                    : <Markdown text={report.text} />}
                </>
              ) : (
                t('waitingReport')
              )}
            </div>
            <div>
              <small>{t('decision')}</small>
              {decision ? (
                <>
                  <b>{t('handAccept')}</b>
                  <Markdown text={decision.text} />
                </>
              ) : (
                t(scene.status === 'awaiting_review' ? 'pendingOwner' : scene.status)
              )}
            </div>
          </>
        )}
      </div>
    </section>
  )
}
