import { t } from '@/i18n'
import { Button, Switch } from '@/components/ui/Controls'
import { Modal } from '@/components/ui/Dialog'
import { Icon } from '@/components/ui/Icon'
import type { Profile } from '../model'
import s from '@/styles/studio.module.css'

export function Rules({
  value,
  patch,
  close,
}: {
  value: Profile
  patch: (next: Partial<Profile>) => void
  close: () => void
}) {
  return (
    <Modal title={t('limits')} close={close}>
      {(['concurrency', 'maxRevisions'] as const).map((key, i) => (
        <div className={s.line} key={key}>
          {t(i ? 'revisions' : 'concurrency')}
          <span className="dsb:inline-flex dsb:items-center dsb:rounded-full dsb:gap-2 dsb:bg-muted">
            <Button
              size="icon"
              aria-label={t(i ? 'decreaseRevisions' : 'decreaseConcurrency')}
              disabled={value[key] <= (i ? 0 : 1)}
              onClick={() => patch({ [key]: value[key] - 1 })}
            >
              <Icon name="subtract" />
            </Button>
            <strong>{value[key]}</strong>
            <Button
              size="icon"
              aria-label={t(i ? 'increaseRevisions' : 'increaseConcurrency')}
              disabled={value[key] >= (i ? 5 : 32)}
              onClick={() => patch({ [key]: value[key] + 1 })}
            >
              <Icon name="add" />
            </Button>
          </span>
        </div>
      ))}
      {(['independentReview', 'escalate'] as const).map((key, i) => (
        <label className={s.line} key={key}>
          {t(i ? 'escalate' : 'independent')}
          <Switch
            aria-label={t(i ? 'escalate' : 'independent')}
            checked={!!value[key]}
            onCheckedChange={(checked) => patch({ [key]: checked })}
          />
        </label>
      ))}
      <p>{t(value.mode + 'Help')}</p>
      <footer>
        <Button variant="default" onClick={close}>
          {t('applyEdit')}
        </Button>
      </footer>
    </Modal>
  )
}
