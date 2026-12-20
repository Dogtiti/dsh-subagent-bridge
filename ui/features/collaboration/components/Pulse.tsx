import { t } from '@/i18n'
import { ink, tone } from '@/lib/palette'
import { Button } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import { label, role, active, upstream, type Actions } from '../agents'
import type { Agent } from '../../../../shared/collaboration.js'
import c from '../live.module.css'

// Each column represents dependency depth, not elapsed time.
export function Pulse({
  agents,
  lead,
  open,
  inspect,
}: Pick<Actions, 'inspect'> & { agents: Agent[]; lead: string; open: () => void }) {
  const parents = agents.map((a) => upstream(agents, a).map((i) => i + 1))
  const levels = [0, ...agents.map(() => 1)]
  for (let k = 0; k < agents.length; k++) {
    const next = parents.map((ids) => 1 + Math.max(...ids.map((i) => levels[i])))
    if (next.every((v, i) => levels[i + 1] === v)) break
    levels.splice(1, agents.length, ...next)
  }
  const cols = Math.max(...levels) + 1
  const rows = levels.map((d) => levels.filter((other) => d === other).length)
  const pitch = 56
  const h = Math.max(124, 12 + Math.max(...rows) * pitch)
  // Reserve space below the last badge for its caption; center the complete node.
  const caption = 18
  const points = levels.map((d, i) => ({
    x: ((d + 0.5) * 1000) / cols,
    y:
      (h - caption) / 2 +
      (levels.slice(0, i).filter((other) => other === d).length - (rows[i] - 1) / 2) * pitch,
    color: i ? role(agents[i - 1], i - 1) : '#598ff2',
    busy: i ? active(agents[i - 1].status) : agents.some((a) => active(a.status)),
  }))
  return (
    <div className={c.band}>
      <div style={{ height: h, minWidth: cols * 115 }}>
        <Button size="bare" variant="plain" aria-label={t('orbits')} onClick={open}>
          <svg viewBox={'0 0 1000 ' + h} preserveAspectRatio="none" aria-hidden>
            {parents.map((ids, i) =>
              ids.map((id) => {
                const p = points[id],
                  q = points[i + 1],
                  mid = (p.x + q.x) / 2
                const arc = (offset: number) =>
                  ['M', p.x, p.y, 'C', mid, p.y + offset, mid, q.y - offset, q.x, q.y].join(' ')
                return (
                  <g key={id + ':' + i} stroke={q.color}>
                    {[-18, -9, 0, 9, 18].map((n) => (
                      <path key={n} d={arc(n)} opacity={n ? 0.22 : 0.65} />
                    ))}
                    <path
                      d="M-4 -4 2 0 -4 4"
                      strokeWidth="1.5"
                      transform={
                        'translate(' +
                        mid +
                        ',' +
                        (p.y + q.y) / 2 +
                        ') rotate(' +
                        (Math.atan2(2 * (q.y - p.y), q.x - p.x) * 180) / Math.PI +
                        ')'
                      }
                    />
                    {q.busy && <path d={arc(0)} pathLength={100} className={c.beam} />}
                  </g>
                )
              }),
            )}
          </svg>
        </Button>
        {points.map(({ x, y, color, busy }, i) => {
          const agent = agents[i - 1]
          const state = agent?.status
          return (
            <Button
              size="bare"
              variant="plain"
              onClick={() => (agent ? inspect(i - 1) : open())}
              key={i}
              data-busy={busy}
              title={agent && label(agent) + ' · ' + t(agent.status)}
              style={{ ...ink(color), left: x / 10 + '%', top: y, maxWidth: 94 / cols + '%' }}
            >
              <i>
                <Icon size={15} name={!agent ? 'planning' : agent.role ? 'review' : agent.type || 'coding'} />
                {state && <em style={ink(tone(state))} />}
              </i>
              <b>{agent ? label(agent) : lead}</b>
            </Button>
          )
        })}
      </div>
    </div>
  )
}
