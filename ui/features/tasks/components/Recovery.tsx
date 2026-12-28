import { useState } from 'react'
import { useStudio } from '@/app/context'
import { t } from '@/i18n'
import { Button } from '@/components/ui/Controls'
import type { Detail } from '../model'
import styles from '../tasks.module.css'

export function Recovery({ info }: { info: Detail }) {
  const { lang } = useStudio()
  const [copied, mark] = useState<boolean>()
  const command = 'dsh_workflow(' + JSON.stringify({ workflowId: info.workflowId, action: 'status' }) + ')'
  const e = info.evidence
  const ci = e && t(e.stale ? 'ciStale' : ({
    success: 'ciSuccess', pending: 'ciPending', failure: 'ciFailure', cancelled: 'ciCancelled', unknown: 'ciUnknown',
  } as const)[e.ci])
  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      mark(true)
    } catch {
      mark(false)
    }
  }
  return (
    <div className={styles.recovery}>
      <Button variant="secondary" size="compact" title={command} onClick={copy}>
        {t(copied ? 'copiedCode' : 'copyRecovery')}
      </Button>
      {copied === false && <code>{command}</code>}
      {e && (
        <div className={styles.evidence} data-stale={e.stale}>
          <a href={e.pullUrl} target="_blank" rel="noreferrer">{e.repo} #{e.pr}</a>
          <a href={e.commitUrl} title={e.head} target="_blank" rel="noreferrer">{e.head.slice(0, 8)}</a>
          {e.runUrl ? <a href={e.runUrl} target="_blank" rel="noreferrer">{ci}</a> : ci}
          <small>{t('observedByCaller', new Date(e.observedAt).toLocaleString(lang))}</small>
        </div>
      )}
    </div>
  )
}
