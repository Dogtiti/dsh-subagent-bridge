import { t } from '@/i18n'
import { ink, tone } from '@/lib/palette'
import s from '@/styles/studio.module.css'

export function Status({ value }: { value: string }) {
  return (
    <span data-status-label="" className={s.status} style={ink(tone(value))}>
      <i />
      {t(value)}
    </span>
  )
}
