import { t } from '@/i18n'
import { ink, colors } from '@/lib/palette'
import type { Task } from '../model'
import styles from '../tasks.module.css'

export function Chain({ task }: { task: Task }) {
  const list = task.agents || []
  if (!list.length) return null
  return (
    <div className={styles.chain}>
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
