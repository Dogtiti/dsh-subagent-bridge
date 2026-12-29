import { useState } from 'react'
import { useStudio } from '@/app/context'
import { diagnostic, reviewLabel, t } from '@/i18n'
import { folder, projectOption } from '@/lib/format'
import { ink, tone } from '@/lib/palette'
import { Button, Segments, Input, SearchField } from '@/components/ui/Controls'
import { Picker } from '@/components/ui/Combobox'
import { Icon } from '@/components/ui/Icon'
import { Status } from '@/components/common/Status'
import { type Task, type Board, title, id, history, attention, filters } from './model'
import { Chain } from './components/Chain'
import s from '@/styles/studio.module.css'
import styles from './tasks.module.css'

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
      [title(task), task.root, ...task.models, task.task_name, task.workflowId, task.operationId]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const groups = [
    matches,
    matches.filter((a) => a.lane === 'running'),
    matches.filter(attention).sort((a, b) => Number(!!b.waitingKey) - Number(!!a.waitingKey)),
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
        <div className={styles.focus}>
          {focus.map((task) => (
            <article key={id(task)} style={ink(tone(task.status))}>
              <div className={s.line}>
                <Status value={task.status} />
                <small>
                  {folder(task.root)}　{date(task)}
                </small>
              </div>
              <Button className={styles.heading} variant="plain" size="bare" onClick={() => open(task)}>
                {title(task)}
              </Button>
              <Chain task={task} />
              {(task.issue || task.review) && (
                <p>
                  {diagnostic(task) ||
                    task.review?.feedback ||
                    reviewLabel(task.review?.verdict)}
                </p>
              )}
              <footer className={s.line}>
                <small>{task.total ? t('subtasks', task.done, task.total) : task.models[0]}</small>
                {task.workflowId && (
                  <Button variant="default" onClick={() => go(task.workflowId!, task.waitingKey)}>
                    {t(task.waitingKey ? 'viewQuestion' : 'viewSpace')} <Icon name="arrow" />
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
              <div key={id(task)} className={styles.history}>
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
