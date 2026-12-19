import { useEffect, useState, useRef } from 'react'
import type { Agent, Prompt, Scene } from '../shared/collaboration.js'
import { Button, Input } from './components/controls'
import { colors, duration, Icon, ink, stageName, Status, useStudio } from './shared'
import { Markdown } from './Markdown'
import { call } from './runtime'
import { t, diagnostic } from './i18n'
import s from './studio.module.css'
import c from './live.module.css'

export const label = (a: Agent) => (a.role ? stageName(a.role) : (a.name ?? ''))
export const role = (a: Agent, i: number) => (a.role ? '#e16e89' : colors[i % colors.length])
export const active = (status: string) => ['running', 'dispatching', 'accepted'].includes(status)
export const priority = (a: Agent) =>
  a.prompt || a.status === 'waiting'
    ? 0
    : ['failed', 'blocked', 'uncertain'].includes(a.status)
      ? 1
      : active(a.status)
        ? 2
        : 3

type Choice = { selected: string[]; custom?: string }
type Draft = { values: Choice[]; state?: 'sending' | 'sent' | 'error' }
const identity = (p: Prompt) => p.operationId + '/' + p.instance

// Drafts belong to a question, not to either view. Never persist answers.
export function useReplies(scene: Scene) {
  const { host } = useStudio()
  const [drafts, set] = useState<Record<string, Draft>>({})
  useEffect(() => {
    const live = scene.agents.flatMap((a) => (a.prompt ? [identity(a.prompt)] : []))
    set((old) =>
      Object.keys(old).some((k) => !live.includes(k))
        ? Object.fromEntries(Object.entries(old).filter(([k]) => live.includes(k)))
        : old,
    )
  }, [scene])
  return (prompt: Prompt) => {
    const key = identity(prompt)
    const { questions, instance, operationId } = prompt
    const { values, state } = drafts[key] ?? { values: questions.map(() => ({ selected: [] })) }
    const busy = state === 'sending' || state === 'sent'
    function update(next: Draft) {
      set((old) => ({ ...old, [key]: next }))
    }
    async function send() {
      update({ values, state: 'sending' })
      try {
        const result = await call<{ answered: boolean }>(
          'answer',
          {
            workflowId: scene.workflowId,
            instance,
            operationId,
            answers: values.map(({ selected, custom }, i) => ({
              id: questions[i].id,
              selected,
              ...(custom?.trim() && { custom: custom.trim() }),
            })),
          },
          host.signal,
        )
        update({ values, state: result.answered ? 'sent' : 'error' })
      } catch {
        update({ values, state: 'error' })
      }
      host.refresh()
    }
    return (
      <div className={c.reply} key={key} data-question="">
        {questions.map(({ question, options, multiSelect }, i) => {
          const { selected, custom } = values[i]
          const change = (choice: Choice) => update({ values: values.map((v, j) => (i === j ? choice : v)) })
          return (
            <div key={i} role="group" aria-label={question}>
              <strong>{question}</strong> {multiSelect && <small>{t('allowMany')}</small>}
              <div className={c.choices}>
                {options?.map(({ label, description }) => {
                  const checked = selected.includes(label)
                  return (
                    <Button
                      size="compact"
                      key={label}
                      title={description}
                      disabled={busy}
                      aria-pressed={checked}
                      onClick={() =>
                        change({
                          selected: checked
                            ? selected.filter((v) => v !== label)
                            : multiSelect
                              ? [...selected, label]
                              : [label],
                          custom: multiSelect ? custom : '',
                        })
                      }
                    >
                      {checked && <Icon name="check" size={13} />}
                      {label}
                    </Button>
                  )
                })}
              </div>
              <Input
                disabled={busy}
                maxLength={2048}
                aria-label={t('customAnswer')}
                placeholder={t('customAnswer')}
                value={custom ?? ''}
                onChange={(e) => change({ selected: multiSelect ? selected : [], custom: e.target.value })}
              />
            </div>
          )
        })}
        {state === 'error' && <p role="alert">{t('oldQuestion')}</p>}
        <Button
          variant="default"
          size="compact"
          disabled={busy || values.some((v) => !v.selected.length && !v.custom?.trim())}
          onClick={send}
        >
          {t(state === 'sent' ? 'sentAnswer' : 'sendAnswer')} <Icon name="arrow" size={14} />
        </Button>
      </div>
    )
  }
}

type Actions = {
  scene: Scene
  reply: ReturnType<typeof useReplies>
  inspect: (index: number, preview?: boolean) => void
}
function Checks({ checks }: Pick<Agent, 'checks'>) {
  return checks?.length ? (
    <div className={c.checks}>
      {checks.map(({ runner, status, total, passed }, i) => (
        <span key={i}>
          <code>{runner}</code> {total != null && passed + '/' + total} <Status value={status} />
        </span>
      ))}
    </div>
  ) : null
}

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
        {a.attention?.issue && <p className={s.error}>{diagnostic(a.attention.issue)}</p>}
        {a.route && (
          <Button size="compact" variant="secondary" onClick={() => route(a.route!, scene.project)}>
            {t('routeFix')} <Icon name="arrow" size={13} />
          </Button>
        )}
        {a.prompt && !replay && !scene.sample
          ? reply(a.prompt)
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
          {tokens?.toLocaleString(lang) ?? '—'} tok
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
                  <b>{t(report.verdict === 'accept' ? 'reviewPassed' : 'reviewChanges')}</b>
                  <Markdown text={report.text} />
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

export function Live(props: Actions & { focus?: string; changed: string[] }) {
  const { scene, focus, changed } = props
  const root = useRef<HTMLDivElement>(null)
  const [all, show] = useState(false)
  const order = scene.agents.map((a, i) => ({ a, i })).sort((x, y) => priority(x.a) - priority(y.a))
  const count = Math.max(4, order.filter(({ a }) => priority(a) === 0).length)
  const top = order.filter(({ a }, i) => i < count || (!!focus && a.key === focus))
  const list = all ? order : top
  useEffect(() => {
    if (!focus) return
    const node = root.current!.querySelectorAll<HTMLElement>('[data-agent]')
    Array.from(node)
      .find((n) => n.dataset.agent === focus)
      ?.scrollIntoView({ block: 'nearest' })
  }, [focus, !!focus && scene.agents.some((a) => a.key === focus)])
  return (
    <>
      <div ref={root} className={c.cards}>
        {list.map(({ a, i }) => (
          <AgentCard
            {...props}
            key={a.key ?? i}
            index={i}
            agent={a}
            changed={!!a.key && ((a.key === focus && !!a.prompt) || changed.includes(a.key))}
          />
        ))}
      </div>
      {order.length > top.length && (
        <Button onClick={() => show(!all)}>
          {all ? t('inspection') : t('otherAgents', order.length - list.length)}
        </Button>
      )}
      <Delivery {...props} />
    </>
  )
}
