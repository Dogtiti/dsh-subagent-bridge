import { useEffect, useState } from 'react'
import { type Target, useStudio } from '@/app/context'
import { call, asIssue } from '@/services/runtime'
import { useFailure } from '@/i18n/hooks/useFailure'
import { diagnostic, reviewLabel, t } from '@/i18n'
import { folder, stageName } from '@/lib/format'
import { Button } from '@/components/ui/Controls'
import { Confirm, Modal } from '@/components/ui/Dialog'
import { Icon } from '@/components/ui/Icon'
import { Markdown } from '@/components/common/Markdown'
import { Chat } from '@/components/common/Chat'
import { Status } from '@/components/common/Status'
import { type Detail, detailHeading, id } from '../model'
import { Recovery } from './Recovery'
import { Chain } from './Chain'
import s from '@/styles/studio.module.css'
import styles from '../tasks.module.css'

export function Drawer({ target, close, inSpace }: { target: Target; close: () => void; inSpace: boolean }) {
  const { revision, host, go } = useStudio()
  const [info, show] = useState<Detail>(),
    [error, fail] = useFailure(),
    [busy, working] = useState(false)
  const [pending, ask] = useState<'cancel' | 'resume' | 'rerun'>()
  const flow = target.workflowId
  const heading = info && detailHeading(info)
  useEffect(() => {
    const ctrl = new AbortController()
    if (!busy)
      call<Detail>(flow ? 'workflow' : 'result', target, ctrl.signal)
        .then((data) => {
          if (!ctrl.signal.aborted) show(data)
        })
        .catch((e) => {
          if (!ctrl.signal.aborted) fail(asIssue(e))
        })
    return () => ctrl.abort()
  }, [target, revision, busy, flow])
  async function change(action: string) {
    if (busy) return
    ask(undefined)
    working(true)
    fail(undefined)
    try {
      const next = await call<Detail>(
        flow ? 'workflow' : 'cancel',
        action === 'reparse' ? { workflowId: flow, action, operationId: info?.reparseOperationId } :
          flow ? { ...target, action, confirm: action === 'rerun' } : target,
      )
      if (action === 'rerun' && next.workflowId) go(next.workflowId)
      host.refresh()
    } catch (e) {
      fail(asIssue(e))
    } finally {
      working(false)
    }
  }
  return (
    <Modal title={t('detailTitle')} drawer close={close}>
      {error && <p className={s.error}>{error}</p>}
      {info ? (
        <>
          <Chain task={info} />
          <h2>{heading}</h2>
          <div className={s.line}>
            <Status value={info.questions.length && info.status === 'running' ? 'waiting' : info.status} />
            <small title={info.root}>
              {folder(info.root)}　{info.total ? t('subtasks', info.done, info.total) : ''}
            </small>
          </div>
          {flow && info.workflowId === flow && <Recovery key={flow} info={info} />}
          {info.goal && info.goal.trim() !== heading && (
            <details key={id(info)}>
              <summary>{t('instructions')}</summary>
              <p>{info.goal}</p>
            </details>
          )}
          <h3>{t('phaseResult')}</h3>
          {info.scopeWarnings?.map(reason => <p key={reason} className={s.error}>{t(reason)}</p>)}
          {info.canRetryReview && <p>{t(info.diagnostic?.code === 'reviewEvidence' ? 'retryEvidenceHint' : 'retryReviewHint')}</p>}
          {info.budgetExceeded && <p className={s.error}>{t('limit')}</p>}
          {info.questions.map((q, i) => (
            <p className={s.notice} key={i}>
              {q}
            </p>
          ))}
          {!!info.questions.length && <small>{t('askHint')}</small>}
          {info.issue && <p className={s.error}>{diagnostic(info)}</p>}
          {info.review && (
            <div className={styles.conclusion} data-result="review">
              <strong className={s.status} data-state={info.review.verdict}>
                <i />
                {reviewLabel(info.review.verdict)}
              </strong>
              {info.review.feedback && <Markdown review text={info.review.feedback} />}
            </div>
          )}
          {info.status === 'awaiting_review' && (
            <p>{t(info.review?.verdict === 'revise' ? 'reviseHint' : 'reviewHint')}</p>
          )}
          {info.result ? (
            <Markdown text={info.result} />
          ) : (
            info.status !== 'awaiting_review' && !info.issue && !info.questions.length && !info.review && <p>{stageName(info.status)}</p>
          )}
          {!!info.conversations.length && (
            <>
              <h3>{t('conversations')}</h3>
              <div className={s.tools}>
                {info.conversations.map(({ name, sessionId }, i) => (
                  <Chat id={sessionId} key={i} name={name} />
                ))}
              </div>
            </>
          )}
          <footer>
            {info.rerunOf && <Button onClick={() => go(info.rerunOf!)}>{t('originalRun')}</Button>}
            {info.rerunId && <Button onClick={() => go(info.rerunId!)}>{t('newRun')}</Button>}
            {info.canRerun && (
              <Button variant="default" disabled={busy} onClick={() => ask('rerun')}>{t('rerun')}</Button>
            )}
            {flow && !inSpace && (
              <Button variant="default" onClick={() => go(flow)}>
                {t('viewSpace')} <Icon name="arrow" />
              </Button>
            )}
            {flow && info.reparseOperationId && (
              <Button disabled={busy} onClick={() => change('reparse')}>{t('reparseReview')}</Button>
            )}
            {info.canResume && (
              <Button disabled={busy} onClick={() => ask('resume')}>
                {t('resume')}
              </Button>
            )}
            {(info.canCancel ||
              (flow && !info.canRerun && !info.rerunId && ['running', 'paused', 'blocked', 'awaiting_review'].includes(info.status))) && (
              <Button disabled={busy} onClick={() => ask('cancel')}>
                {t(flow ? 'cancelFlow' : 'cancel')}
              </Button>
            )}
          </footer>
        </>
      ) : (
        !error && t('reading')
      )}
      {pending && (
        <Confirm
          label={t(pending === 'cancel' ? (flow ? 'cancelFlow' : 'cancel') : pending)}
          text={t(pending === 'cancel' ? 'stop' : pending + 'Prompt')}
          close={() => ask(undefined)}
          onConfirm={() => change(pending)}
        />
      )}
    </Modal>
  )
}
