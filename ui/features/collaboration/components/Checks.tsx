import { Status } from '@/components/common/Status'
import type { Agent } from '../../../../shared/collaboration.js'
import c from '../live.module.css'

export function Checks({ checks }: Pick<Agent, 'checks'>) {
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
