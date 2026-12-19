import { useEffect, useState, useRef } from 'react'
import { useStudio } from '@/app/context'
import { call, asIssue } from '@/services/runtime'
import { useFailure } from '@/i18n/hooks/useFailure'
import { t } from '@/i18n'
import { folder, projectOption } from '@/lib/format'
import { Button, Segments } from '@/components/ui/Controls'
import { CommandList } from '@/components/ui/Combobox'
import { Confirm, Modal } from '@/components/ui/Dialog'
import { Icon } from '@/components/ui/Icon'
import { types, normalize, profile, type Route, type Profile, type Policy } from './model'
import { Models } from './components/Models'
import { Network } from './components/Network'
import { Rules } from './components/Rules'
import { CodexHooks } from './components/CodexHooks'
import s from '@/styles/studio.module.css'
import styles from './topology.module.css'

const modes = ['off', 'manual', 'auto', 'strict']

export function Topology({ projects, visible, jump }: { projects: string[]; visible: boolean; jump?: { key: string; project?: string } }) {
  const { host } = useStudio()
  const [scope, setScope] = useState(''),
    [draft, change] = useState<Profile>(),
    [saved, save] = useState<Profile>()
  const [dialog, open] = useState(''),
    [catalog, models] = useState<string[]>([])
  const [busy, wait] = useState(false),
    [error, fail] = useFailure()
  const workspace = useRef<HTMLDivElement>(null)
  const [query, search] = useState('')
  const path = /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(query.trim()) ? query.trim() : ''
  const [pendingScope, askScope] = useState<string>()
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const patch = (next: Partial<Profile>) => {
    fail(undefined)
    change({ ...draft!, ...next })
  }
  const close = () => {
    open('')
    askScope(undefined)
  }
  function switchScope(cwd: string) {
    if (cwd === scope) return close()
    if (dirty) askScope(cwd)
    else void load(cwd)
  }
  async function load(cwd: string, signal = host.signal) {
    wait(true)
    fail(undefined)
    close()
    try {
      const { profile: p } = await call<{ profile: Policy }>('policy', { cwd: cwd || undefined }, signal)
      if (signal.aborted) return
      setScope(cwd)
      change(profile(p))
      save(profile(p))
    } catch (e) {
      if (!signal.aborted) fail(asIssue(e))
    } finally {
      if (!signal.aborted) wait(false)
    }
  }
  useEffect(() => {
    const controller = new AbortController()
    void load(jump?.project ?? '', controller.signal)
    void call<string[]>('models', {}, controller.signal)
      .then(models)
      .catch(() => {})
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!visible || busy || !draft || dialog) return
    const studio = workspace.current!.closest<HTMLElement>('[data-studio]')!
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return
      if ((event.target as Element).closest('input, textarea, [contenteditable], dialog')) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        open('execution')
      }
    }
    studio.addEventListener('keydown', shortcut)
    return () => studio.removeEventListener('keydown', shortcut)
  }, [visible, dialog, busy, draft])
  const seen = useRef<typeof jump>(undefined)
  useEffect(() => {
    if (!visible || !jump || busy || !draft) return
    if (jump !== seen.current) {
      seen.current = jump
      if ((jump.project ?? '') !== scope) return switchScope(jump.project ?? '')
    }
    if (!dialog && (jump.project ?? '') === scope) {
      const nodes = workspace.current?.querySelectorAll<HTMLButtonElement>('[data-role]')
      Array.from(nodes ?? []).find(node => node.dataset.role === jump.key)?.focus()
    }
  }, [jump, scope, busy, visible, !!draft])
  if (!visible) return null
  async function commit() {
    if (!draft || busy) return
    if (!draft.executor?.pool.length && draft.mode !== 'off') return fail('needDefaultExecutor')
    wait(true)
    fail(undefined)
    try {
      const p = profile(
        await call<Policy>('configure', { cwd: scope || undefined, profile: draft }, host.signal),
      )
      save(p)
      change(p)
      host.refresh()
    } catch (e) {
      fail(asIssue(e))
    } finally {
      wait(false)
    }
  }
  function assign(route: Route) {
    if (dialog === 'planning') patch({ planner: route.pool[0] || 'caller' })
    else if (dialog === 'execution') patch({ executor: route.pool.length ? route : undefined })
    else {
      const routes = { ...draft!.routes }
      if (route.pool.length) routes[dialog] = route
      else delete routes[dialog]
      patch({ routes })
    }
    close()
  }
  const extra = Object.keys(draft?.routes || {}).filter((k) => !types.includes(k))
  return (
    <div className={s.workspace} ref={workspace}>
      {error && (
        <div className={s.error} role="alert">
          {error} {!draft && <Button onClick={() => load(scope)}>{t('retryLoad')}</Button>}
        </div>
      )}
      {draft && (
        <>
          <div className={styles.controls} inert={busy}>
            <Button
              onClick={() => {
                search('')
                open('scope')
              }}
              title={scope || t('scope')}
            >
              <Icon name="folder" />
              {scope ? folder(scope) : t('allProjects')}
              <Icon name="down" size={13} />
            </Button>
            <Segments
              label={t('mode')}
              value={draft.mode}
              onChange={(mode) => patch({ mode })}
              items={modes.map((id) => ({ id, label: t(id), title: t(id + 'Help') }))}
            />
            <span data-spacer="" className={s.spacer} />
            <CodexHooks />
            <Button onClick={() => open('rules')}>
              <Icon name="rules" />
              {t('limits')}
            </Button>
          </div>
          {jump && (jump.project ?? '') === scope && <small style={{ textAlign: 'center' }}>{t(jump.key)} · {t('futureOnly')}</small>}
          <div className={styles.topology} inert={busy}>
            <Network value={draft} edit={open} />
            {extra.length > 0 && (
              <div className={s.tools}>
                {extra.map((k) => (
                  <Button key={k} onClick={() => open(k)}>
                    {k}
                  </Button>
                ))}
              </div>
            )}
          </div>
          {dirty && (
            <div className={styles.save}>
              <span>{t('unsaved')}</span>
              <Button
                disabled={busy}
                onClick={() => {
                  change(saved)
                  fail(undefined)
                }}
              >
                {t('reset')}
              </Button>
              <Button disabled={busy} variant="default" onClick={commit}>
                {t('save')}
              </Button>
            </div>
          )}
          {dialog === 'scope' ? (
            <Modal title={t('scope')} close={close}>
              <div className={styles.spotlight}>
                <CommandList
                  label={t('scope')}
                  placeholder={scope || t('projectPath')}
                  query={query}
                  search={search}
                  selected={scope}
                  onPick={(value) => value === path ? switchScope(value) : search(value)}
                  items={
                    path && !projects.includes(path)
                      ? [...projects.map(projectOption), { value: path, label: t('load'), detail: path }]
                      : projects.map(projectOption)
                  }
                />
              </div>
              <footer>
                <Button onClick={() => switchScope('')}>{t('allProjects')}</Button>
                <Button variant="default" disabled={!path} onClick={() => switchScope(path)}>
                  {t('load')}
                </Button>
              </footer>
              {pendingScope !== undefined && (
                <Confirm
                  text={t('discardPrompt')}
                  label={t('scope')}
                  close={() => askScope(undefined)}
                  onConfirm={() => load(pendingScope)}
                />
              )}
            </Modal>
          ) : dialog === 'rules' ? (
            <Rules value={draft} patch={patch} close={close} />
          ) : (
            dialog && (
              <Models
                role={dialog}
                catalog={catalog}
                close={close}
                apply={assign}
                initial={
                  dialog === 'planning'
                    ? normalize(draft.planner === 'caller' ? undefined : draft.planner)
                    : dialog === 'execution'
                      ? normalize(draft.executor)
                      : normalize(draft.routes[dialog])
                }
              />
            )
          )}
        </>
      )}
    </div>
  )
}
