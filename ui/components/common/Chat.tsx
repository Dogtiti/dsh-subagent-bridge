import { useStudio } from '@/app/context'
import { t } from '@/i18n'
import { Button } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'

export function Chat({ id, name }: { id: string; name?: string }) {
  const { host } = useStudio()
  const ok = host.session(id)
  return (
    <Button
      variant="default"
      disabled={!ok}
      title={ok ? t('openChat') : t('noSession')}
      onClick={(e) => {
        if (!host.session(id, true)) {
          e.currentTarget.setAttribute('disabled', '')
          e.currentTarget.title = t('unavailableChat')
        }
      }}
    >
      {name || t('openChat')} <Icon name="arrow" />
    </Button>
  )
}
