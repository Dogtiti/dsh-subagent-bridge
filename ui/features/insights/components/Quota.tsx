import { useState } from 'react'
import { readQuota, type QuotaWindow } from '@/services/quota'
import { useStudio } from '@/app/context'
import { t } from '@/i18n'
import { Button } from '@/components/ui/Controls'
import { Picker } from '@/components/ui/Combobox'
import s from '@/styles/studio.module.css'

export function Quota({ providers }: { providers: string[] }) {
  const [choice, pick] = useState(providers[0]),
    [busy, wait] = useState(false),
    [quota, set] = useState<{ provider: string; windows: QuotaWindow[] }>()
  const { host } = useStudio()
  const provider = providers.includes(choice) ? choice : providers[0]
  const windows = quota?.provider === provider ? quota.windows : undefined
  async function load() {
    wait(true)
    set({ provider, windows: await readQuota(provider, host.signal) })
    wait(false)
  }
  return (
    <div data-quota="" className={s.tools}>
      <Picker
        compact
        label={t('provider')}
        value={provider}
        disabled={busy}
        items={providers.map((value) => ({ value, label: value }))}
        onPick={(value) => {
          pick(value)
          set(undefined)
        }}
      />
      <Button variant="default" disabled={busy} title={t('quota')} onClick={load}>
        {t(busy ? 'checking' : 'checkQuota')}
      </Button>
      {windows && (
        <small>
          {windows.length
            ? windows
                .map((w) =>
                  t(
                    'remaining',
                    t(w.id),
                    Number.isFinite(w.usedPercent) ? Math.max(0, 100 - w.usedPercent).toFixed(1) + '%' : '—',
                  ),
                )
                .join(' · ')
            : t('noQuota')}
        </small>
      )}
    </div>
  )
}
