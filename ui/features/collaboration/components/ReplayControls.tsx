import { t } from '@/i18n'
import { Button } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import { ink } from '@/lib/palette'
import type { Playback } from '../hooks/useOrbit'
import { label } from '../agents'
import s from '@/styles/studio.module.css'
import styles from '../space.module.css'

export function ReplayControls({
  receipt, available, toggleReceipt, replay, playing, play, move, ended, elapsed, event,
  agents, lead, headline, summary, revisions, track, bar,
}: Playback) {
  const started = new Map<number, number>()
  return (
    <div className={styles.transport} data-transport="" data-replay={replay}>
      <div data-row="" className={s.line}>
        <Button
          variant="default"
          title={t('receiptHint')}
          onClick={() => (playing ? play(false) : move(!replay || ended ? 0 : elapsed.current, true))}
        >
          <Icon name={playing ? 'pause' : 'play'} />
          {t(playing ? 'pauseSpace' : ended ? 'restartSpace' : replay ? 'resumeSpace' : 'playSpace')}
        </Button>
        <div className={styles.caption}>
          {replay && event?.index != null && agents[event.index] ? label(agents[event.index]) : lead}{' '}
          <span>{replay ? headline : summary}</span>
        </div>
        <div className={styles.actions}>
          {revisions.length > 0 && (
            <Button
              className={styles.revise}
              title={t('jumpBack')}
              onClick={() =>
                move(
                  (revisions.find((c) => !replay || c.time > elapsed.current) ?? revisions[0]).time + 520,
                )
              }
            >
              <Icon name="back" />
              {t('handoffBack')} {revisions.length}
            </Button>
          )}
          {available && (
            <Button aria-pressed={receipt} onClick={toggleReceipt}>
              <Icon name="complex" size={15} />
              {t('delivery')}
            </Button>
          )}
          <Button hidden={!replay} disabled={!replay} onClick={() => move()}>
            {t('jumpLive')}
          </Button>
        </div>
      </div>
      <div className={styles.tracks}>
        {track.cues.map(({ time, event, color }, i) => {
          if (event.kind === 'start') started.set(event.index!, time)
          const from = event.kind === 'finish' ? started.get(event.index!) : undefined
          return (
            <span key={i} style={{ ...ink(color), left: (time / track.duration) * 100 + '%' }}>
              {from != null && (
                <i
                  style={{
                    width: ((time - from) / track.duration) * 100 + 'cqw',
                    top: 9 + (event.index! % 6) * 3,
                  }}
                />
              )}
            </span>
          )
        })}
        <input
          ref={bar}
          aria-label={t('seekSpace')}
          type="range"
          min={0}
          max={track.duration}
          step={1}
          onInput={(e) => move(e.currentTarget.valueAsNumber)}
        />
      </div>
    </div>
  )
}
