import { useState, useMemo } from 'react'
import { useStudio } from '@/app/context'
import { t } from '@/i18n'
import { stageName } from '@/lib/format'
import { ink } from '@/lib/palette'
import { Button, Segments } from '@/components/ui/Controls'
import { Picker } from '@/components/ui/Combobox'
import { Icon } from '@/components/ui/Icon'
import { Status } from '@/components/common/Status'
import { useOrbit } from './hooks/useOrbit'
import { AgentCard } from './components/AgentCard'
import { Delivery } from './components/Delivery'
import { Pulse } from './components/Pulse'
import { ReplayControls } from './components/ReplayControls'
import { Live } from './components/Live'
import { useReturn } from './hooks/useReturn'
import { label, file } from './agents'
import { hub } from './replay'
import { example } from './example'
import type { Scene } from '../../../shared/collaboration.js'
import s from '@/styles/studio.module.css'
import nodeStyle from '@/graphics/orbit.module.css'
import styles from './space.module.css'
import c from './live.module.css'

export type SpaceData = {
  space?: Scene
  items: { workflowId: string; goal: string; status: string; createdAt: number }[]
}

const short = (goal: string) => goal?.split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/, 1)[0] || t('flow')

export function Space({
  data,
  pick,
  focus,
}: {
  data: SpaceData
  focus?: string
  pick: (id?: string) => void
}) {
  const [sample, demo] = useState(false)
  const fixture = useMemo(() => example(), [])
  const space = data.space || (sample && !data.items.length ? fixture : undefined)
  if (!space)
    return (
      <div className={s.empty}>
        <span className={styles.emptyArt}>
          <Icon name="space" size={40} />
        </span>
        <h2>{t('noFlows')}</h2>
        <p>{t('flowHint')}</p>
        <Button variant="default" onClick={() => demo(true)}>
          <Icon name="play" />
          {t('playExample')}
        </Button>
      </div>
    )
  return (
    <Stage
      key={space.workflowId || 'example'}
      focus={focus}
      space={space}
      items={data.items}
      pick={pick}
      exit={() => demo(false)}
    />
  )
}

function GroupChats({ space }: { space: Scene }) {
  const { host, lang } = useStudio()
  const seen = new Set<string>()
  // A session can appear in both start and finish events, or several attempts.
  const items = space.events.flatMap((event) => {
    const id = event.sessionId ?? event.attempt?.sessionId
    const agent = space.agents[event.index ?? hub]
    if (!id || !agent || seen.has(id) || !host.session(id)) return []
    seen.add(id)
    const detail = [event.model, new Date(event.at).toLocaleString(lang)].filter(Boolean).join(' · ')
    return [{ value: id, label: label(agent), detail }]
  })
  if (!items.length) return null
  return (
    <Picker
      label={t('groupChats')}
      placeholder={t('searchChats')}
      value=""
      items={items}
      onPick={(id) => host.session(id, true)}
    >
      {t('groupChats')} · {items.length}
    </Picker>
  )
}

function Stage({
  space,
  focus,
  items,
  pick,
  exit,
}: {
  space: Scene
  focus?: string
  items: SpaceData['items']
  pick: (id?: string) => void
  exit: () => void
}) {
  const { lang, detail } = useStudio()
  const { delta, returning, dismissNotice } = useReturn(space)
  const {
    view, setView, live,
    canvas, cast, columns, info, group, total, setPage,
    selected, selectedAgent, inspect, clear, panel, preview, impact,
    controls,
  } = useOrbit(space, returning)
  const { agents, lead, summary, receipt, replay, ended, play, move } = controls
  const actions = { scene: space, inspect }
  const title = items.find((x) => x.workflowId === space.workflowId)?.goal
  return (
    <div data-stage="" className={s.workspace} onClickCapture={dismissNotice} onKeyDownCapture={dismissNotice}>
      <div className={styles.sceneBar}>
        {space.sample ? (
          <>
            <strong>{t('sample')}</strong>
            <Button onClick={exit}>{t('exitSample')}</Button>
          </>
        ) : (
          <>
            <Picker
              label={t('pickFlow')}
              icon="space"
              value={space.workflowId || ''}
              onPick={pick}
              items={items.map((item) => ({
                value: item.workflowId,
                label: short(item.goal),
                detail: new Date(item.createdAt).toLocaleString(lang),
              }))}
            >
              {t(space.batch ? 'handBatch' : 'flow')}{title && ' · ' + short(title)}
            </Picker>
            <Button onClick={() => detail({ workflowId: space.workflowId })}>
              {t('detailTitle')} <Icon name="arrow" />
            </Button>
            <GroupChats space={space} />
          </>
        )}
        <span data-spacer="" className={s.spacer} />
        <Status value={ended ? 'replayEnded' : replay ? 'replayState' : space.status} />
        {!space.sample && (
          <Segments
            label={t('perspective')}
            value={view}
            items={(['streams', 'orbits'] as const).map((id) => ({ id, label: t(id) }))}
            onChange={(id) => {
              if (id !== view) {
                move()
                setView(id)
              }
            }}
          />
        )}
        {!live && total > 1 && (
          <>
            <Button
              size="icon"
              aria-label={t('previousPage')}
              onClick={() => {
                play(false)
                clear()
                setPage((group + total - 1) % total)
              }}
            >
              <Icon name="previous" />
            </Button>
            {group + 1}/{total}
            <Button
              size="icon"
              aria-label={t('nextPage')}
              onClick={() => {
                play(false)
                clear()
                setPage((group + 1) % total)
              }}
            >
              <Icon name="next" />
            </Button>
          </>
        )}
      </div>
      {delta && !receipt && (
        <div role="status" className={c.notice} style={{ bottom: live ? 16 : 84 }}>
          {t('changesSince', delta.keys.length, delta.pending)}
        </div>
      )}
      {live ? (
        <div key="streams" className={c.stream} data-stream="">
          <Pulse inspect={inspect} agents={agents} lead={lead} open={() => setView('orbits')} />
          <Live {...actions} focus={focus} changed={delta?.keys ?? []} />
        </div>
      ) : (
        <div key="orbits" className={styles.orbit}>
          <div className={styles.stage}>
            <div
              className={styles.sky}
              data-impact={preview}
              onClick={(e) => {
                if (!(e.target as Element).closest('button')) clear()
              }}
            >
              <canvas ref={canvas} aria-hidden />
              <div ref={cast} className={styles.cast}>
                {columns.map((group) => (
                  <div key={group[0]}>
                    {group.map((i) => {
                      const { a, ink: color, state, alert, busy } = info(i)
                      const icon = !a ? 'planning' : a.role ? 'review' : a.type || 'coding'
                      return (
                        <Button
                          key={i}
                          variant="plain"
                          size="bare"
                          className={nodeStyle.member}
                          data-member={i}
                          data-dim={!!impact && !impact.has(i)}
                          data-changed={a?.key && delta?.keys.includes(a.key)}
                          data-state={state}
                          data-busy={busy}
                          style={ink(color)}
                          aria-pressed={selected === i}
                          onClick={() => {
                            if (i === hub)
                              return space.sample ? move() : detail({ workflowId: space.workflowId })
                            if (selected === i) clear()
                            else inspect(i)
                          }}
                        >
                          <span data-badge="" className={nodeStyle.badge}>
                            <Icon name={icon} size={24} />
                            {state === 'completed' && (
                              <b>
                                <Icon name="check" size={12} />
                              </b>
                            )}
                          </span>
                          <strong>{a ? label(a) : lead}</strong>
                          <span>
                            {a?.model ||
                              (!a ? summary : a.role ? t('notStarted') : stageName(a.type || 'unknown'))}
                          </span>
                          <small data-alert={alert}>
                            {alert ? (state === 'waiting' ? '?  ' : '!  ') : ''}
                            {t(state)}
                            {a && (a.activity || file(a)) ? ' · ' + (a.activity ? t(a.activity) : file(a)) : ''}
                          </small>
                        </Button>
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
            <ReplayControls {...controls} />
          </div>
          {(receipt || selectedAgent) && (
            <div className={c.rail} ref={panel} data-inspect="">
              {receipt ? (
                <Delivery {...actions} close={clear} />
              ) : selectedAgent && selected != null && (
                <AgentCard
                  key={selected}
                  {...actions}
                  agent={selectedAgent}
                  index={selected}
                  replay={replay}
                  close={clear}
                  preview={
                    preview
                      ? Array.from(impact ?? [])
                          .filter((i) => i !== selected)
                          .map((i) => label(agents[i]))
                      : undefined
                  }
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
