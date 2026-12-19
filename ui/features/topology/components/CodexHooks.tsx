import { useEffect, useState } from 'react'
import { useStudio } from '@/app/context'
import { call, message } from '@/services/runtime'
import { diagnostic, t } from '@/i18n'
import { ink } from '@/lib/palette'
import { Button } from '@/components/ui/Controls'
import { Confirm, Modal } from '@/components/ui/Dialog'
import { Icon } from '@/components/ui/Icon'
import s from '@/styles/studio.module.css'
import styles from '../topology.module.css'

type Health = { installed: boolean; needsUpdate: boolean; issue?: string; lastSeenAt?: number }

export function CodexHooks() {
  const [show, open] = useState(false),
    [info, set] = useState<Health>()
  const [removing, remove] = useState(false)
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const { host, lang } = useStudio()
  async function check(action: string, signal = host.signal) {
    remove(false)
    wait(true)
    fail('')
    try {
      const value = await call<Health>('codexHooks', { action, confirm: action !== 'status' }, signal)
      if (!signal.aborted) set(value)
    } catch (e) {
      if (!signal.aborted) fail(message(e))
    } finally {
      if (!signal.aborted) wait(false)
    }
  }
  useEffect(() => {
    const controller = new AbortController()
    void check('status', controller.signal)
    return () => controller.abort()
  }, [])
  const installed = info?.installed,
    stale = info?.needsUpdate,
    seen = installed && !stale && info?.lastSeenAt
  const health = busy
    ? 'checking'
    : error || info?.issue
      ? 'checkFailed'
      : stale
        ? 'updateNeeded'
        : seen
          ? 'received'
          : installed
            ? 'installed'
            : 'unconfigured'
  return (
    <>
      <Button
        className={styles.health}
        title={t(health)}
        onClick={() => open(true)}
        style={ink(error || info?.issue ? '#e96363' : seen ? '#22bd87' : '#e8a342')}
      >
        <i />
        Codex Hook
        <Icon name="down" size={13} />
      </Button>
      {show && (
        <Modal title="Codex Hook" close={() => open(false)}>
          <strong>{t(health)}</strong>
          {error || info?.issue ? (
            <p className={s.error}>{error || diagnostic(info?.issue ?? '')}</p>
          ) : (
            <p>
              {seen
                ? t('seen', new Date(seen).toLocaleString(lang))
                : t(stale ? 'updateHelp' : installed ? 'trust' : 'setupHelp')}
            </p>
          )}
          <p>{t('hookScope')}</p>
          <footer>
            <Button disabled={busy} onClick={() => check('status')}>
              {t('checkHooks')}
            </Button>
            {installed && (
              <Button disabled={busy} onClick={() => remove(true)}>
                {t('remove')}
              </Button>
            )}
            {(!installed || stale) && (
              <Button
                variant="default"
                disabled={busy || !!error || !!info?.issue}
                onClick={() => check('install')}
              >
                {t(stale ? 'update' : 'installHooks')}
              </Button>
            )}
          </footer>
          {removing && (
            <Confirm
              text={t('removePrompt')}
              label={t('remove')}
              close={() => remove(false)}
              onConfirm={() => check('remove')}
            />
          )}
        </Modal>
      )}
    </>
  )
}
