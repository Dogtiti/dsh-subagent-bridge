import { Button, Segments, Input, SearchField } from './components/controls'
import { Picker } from './components/combobox'
import { Confirm } from './components/dialog'
import { useEffect, useState } from 'react'
import { call, message } from './runtime'
import {
  Chat,
  colors,
  folder,
  projectOption,
  Icon,
  ink,
  Modal,
  stageName,
  Status,
  type Target,
  tone,
  useStudio,
} from './shared'
import { diagnostic, t } from './i18n.js'
import { Markdown } from './Markdown'
import s from './studio.module.css'

type Task = Target & {
  waitingKey?: string
  goal?: string
  title?: string
  task_name?: string
  root: string
  models: string[]
  status: string
  lane: string
  stage?: string
  createdAt: number
  completedAt?: number
  issue?: string
  done?: number
  total?: number
  agents?: { name: string; status: string }[]
  review?: { verdict: string; feedback?: string }
  budgetExceeded?: boolean
}
type Detail = Task & {
  questions: string[]
  conversations: { name: string; sessionId: string }[]
  result?: string
  canCancel?: boolean
  canResume?: boolean
  canRerun?: boolean
  rerunOf?: string
  rerunId?: string
}
export type Board = { workers: Task[]; workflows: Task[] }
const title = (task: Task) => task.goal || task.title || task.task_name || t('directTask')
function detailHeading(task: Task) {
  const text = task.title?.trim() || title(task).trim()
  // Keep dots in file names and versions. The full goal remains available below.
  const first = text.split(/[\r\n]|[。！？](?=.)|[.!?](?=\s)/, 1)[0].trim() || text
  return first.replace(/^(.{32}).+/u, '$1…')
}
const id = (task: Task) => task.workflowId || task.operationId
const history = (x: Task) => ['completed', 'cancelled'].includes(x.lane)
const attention = (x: Task) => ['blocked', 'awaiting_review'].includes(x.lane)
const filters = ['allTasks', 'running', 'actionNeeded', 'completed']
function Chain({ task }: { task: Task }) {
  const list = task.agents || []
  if (!list.length) return null
  return (
    <div className={s.chain}>
      <span style={ink('#5085f6')}>
        <i />
        {t('main')}
      </span>
      {list.slice(0, 5).map(({ name, status }, i) => (
        <span key={i} title={name + ' · ' + t(status)} style={ink(colors[i % colors.length])}>
          <i data-status={status} />
          {name}
        </span>
      ))}
      {list.length > 5 && <small>+{list.length - 5}</small>}
    </div>
  )
}
export function Tasks({ board }: { board: Board }) {
  const { lang, go, detail } = useStudio()
  const [filter, set] = useState(0),
    [query, search] = useState(''),
    [root, scope] = useState('')
  const all = [...board.workflows, ...board.workers].sort((a, b) => b.createdAt - a.createdAt)
  const projects = [...new Set(all.map((x) => x.root))]
  const matches = all.filter(
    (task) =>
      (!root || root === task.root) &&
      [title(task), task.root, ...task.models, task.task_name]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const groups = [
    matches,
    matches.filter((a) => a.lane === 'running'),
    matches.filter(attention),
    matches.filter((a) => a.lane === 'completed'),
  ]
  const focus = groups[filter].filter((x) => !history(x))
  const past = groups[filter].filter(history)
  const open = (x: Task) =>
    detail(x.workflowId ? { workflowId: x.workflowId } : { operationId: x.operationId })
  const date = (x: Task) =>
    new Date(x.completedAt || x.createdAt).toLocaleString(lang, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  return (
    <div className={s.scroll}>
      <div className={s.sheet}>
        <div className={s.tools}>
          <Segments
            label={t('taskFilter')}
            value={filters[filter]}
            onChange={(v) => set(filters.indexOf(v))}
            items={filters.map((id, i) => ({
              id,
              label: (
                <>
                  {t(id)} <small>{groups[i].length}</small>
                </>
              ),
            }))}
          />
          <span className={s.spacer} />
          <SearchField>
            <Input
              type="search"
              aria-label={t('query')}
              placeholder={t('query')}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </SearchField>
          <Picker
            label={t('projectFilter')}
            placeholder={t('findProject')}
            icon="folder"
            value={root}
            onPick={scope}
            items={[{ value: '', label: t('allProjects') }, ...projects.map(projectOption)]}
          />
        </div>
        {!groups[filter].length && <div className={s.empty}>{t('nothing')}</div>}
        <div className={s.focus}>
          {focus.map((task) => (
            <article key={id(task)} style={ink(tone(task.status))}>
              <div className={s.line}>
                <Status value={task.status} />
                <small>
                  {folder(task.root)}　{date(task)}
                </small>
              </div>
              <Button className={s.heading} variant="plain" size="bare" onClick={() => open(task)}>
                {title(task)}
              </Button>
              <Chain task={task} />
              {(task.issue || task.review) && (
                <p>
                  {task.issue ||
                    task.review?.feedback ||
                    t(task.review?.verdict === 'accept' ? 'reviewPassed' : 'reviewChanges')}
                </p>
              )}
              <footer className={s.line}>
                <small>{task.total ? t('subtasks', task.done, task.total) : task.models[0]}</small>
                {task.workflowId && (
                  <Button variant="default" onClick={() => go(task.workflowId!, task.waitingKey)}>
                    {t(task.waitingKey ? 'answerNow' : 'viewSpace')} <Icon name="arrow" />
                  </Button>
                )}
              </footer>
            </article>
          ))}
        </div>
        {!!past.length && (
          <>
            <h3>
              {t('recent')} <small>{past.length}</small>
            </h3>
            {past.map((task) => (
              <div key={id(task)} className={s.history}>
                <Button variant="plain" onClick={() => open(task)}>
                  <Status value={task.status} />
                  <span>
                    <strong>{title(task)}</strong>
                    <small>
                      {folder(task.root)}　{task.models.join(' · ')}
                    </small>
                  </span>
                  <time>{date(task)}</time>
                </Button>
                {task.workflowId && (
                  <Button
                    title={t('viewSpace')}
                    aria-label={t('viewSpace')}
                    onClick={() => go(task.workflowId!)}
                  >
                    <Icon name="space" />
                    <Icon name="arrow" size={12} />
                  </Button>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

export function Drawer({ target, close, inSpace }: { target: Target; close: () => void; inSpace: boolean }) {
  const { revision, host, go } = useStudio()
  const [info, show] = useState<Detail>(),
    [error, fail] = useState(''),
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
          if (!ctrl.signal.aborted) fail(message(e))
        })
    return () => ctrl.abort()
  }, [target, revision, busy, flow])
  async function change(action: string) {
    if (busy) return
    ask(undefined)
    working(true)
    fail('')
    try {
      const next = await call<Detail>(
        flow ? 'workflow' : 'cancel',
        flow ? { ...target, action, confirm: action === 'rerun' } : target,
      )
      if (action === 'rerun' && next.workflowId) go(next.workflowId)
      host.refresh()
    } catch (e) {
      fail(message(e))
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
          {info.goal && info.goal.trim() !== heading && (
            <details key={id(info)}>
              <summary>{t('instructions')}</summary>
              <p>{info.goal}</p>
            </details>
          )}
          <h3>{t('phaseResult')}</h3>
          {info.budgetExceeded && <p className={s.error}>{t('limit')}</p>}
          {info.questions.map((q, i) => (
            <p className={s.notice} key={i}>
              {q}
            </p>
          ))}
          {info.issue && <p className={s.error}>{diagnostic(info.issue)}</p>}
          {info.review && (
            <div className={s.conclusion} data-result="review">
              <strong>{t(info.review.verdict === 'revise' ? 'reviewChanges' : 'reviewPassed')}</strong>
              {info.review.feedback && <Markdown text={info.review.feedback} />}
            </div>
          )}
          {info.status === 'awaiting_review' && (
            <p>{t(info.review?.verdict === 'revise' ? 'reviseHint' : 'reviewHint')}</p>
          )}
          {info.result ? (
            <Markdown text={info.result} />
          ) : (
            !info.issue && !info.questions.length && !info.review && <p>{stageName(info.status)}</p>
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
