import { Button, Segments, Switch } from './components/controls'
import { CommandList } from './components/combobox'
import { Confirm } from './components/dialog'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { call, message } from './runtime'
import { colors, folder, projectOption, Icon, ink, Modal, modelName, useStudio } from './shared'
import { Models, normalize, profile, type Profile, type Policy, type Route } from './Models'
import { diagnostic, t } from './i18n.js'
import { orbit } from './orbit.js'
import s from './studio.module.css'

const types = ['coding', 'ui', 'documentation', 'review', 'complex', 'research']
const modes = ['off', 'manual', 'auto', 'strict']
type Health = { installed: boolean; needsUpdate: boolean; issue?: string; lastSeenAt?: number }
function Hooks() {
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
        className={s.health}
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

function Network({ value, edit }: { value: Profile; edit: (role: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { dark, lang } = useStudio()
  useLayoutEffect(() => {
    const el = canvas.current!,
      root = el.parentElement!,
      paint = orbit(el),
      ctx = el.getContext('2d')!
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    const links: Array<(ms: number) => void> = []
    function connect(x: number, y: number, u: number, v: number, bend: number, color: string, muted = false) {
      const cx = (x + u) / 2,
        cy = (y + v) / 2 + bend
      const path = new Path2D()
      path.moveTo(x, y)
      path.quadraticCurveTo(cx, cy, u, v)
      links.push((time) => {
        ctx.save()
        ctx.strokeStyle = color + (muted ? '63' : '85')
        ctx.lineWidth = muted ? 1 : 1.35
        if (muted) ctx.setLineDash([4, 5])
        ctx.stroke(path)
        if (!muted && !media.matches) {
          const f = (time / 3200 + Math.abs(u) / 300) % 1,
            g = 1 - f
          ctx.fillStyle = ctx.shadowColor = color
          ctx.shadowBlur = 7
          ctx.beginPath()
          ctx.arc(
            x * g * g + 2 * cx * f * g + u * f * f,
            y * g * g + 2 * cy * f * g + v * f * f,
            2.6,
            0,
            2 * Math.PI,
          )
          ctx.fill()
        }
        ctx.restore()
      })
    }
    function measure() {
      const bounds = el.getBoundingClientRect(),
        members = new Map()
      const points = Array.from(root.querySelectorAll<HTMLElement>('[data-role]')).map((node, i) => {
        const badge = node.firstElementChild!,
          box = badge.getBoundingClientRect()
        const color = node.style.getPropertyValue('--tone')
        members.set(i, { node, badge, color, ink: color, busy: i < 2 })
        return {
          x: box.x + box.width / 2 - bounds.x,
          y: box.y + box.height / 2 - bounds.y,
          bottom: node.getBoundingClientRect().bottom - bounds.y,
          color,
          muted: node.dataset.default === 'true',
        }
      })
      paint.set({ dark, members, cues: [], links: [] })
      links.length = 0
      const [a, b, ...satellites] = points
      connect(a.x, a.y, b.x, b.y, -36, a.color)
      connect(b.x, b.y, a.x, a.y, 36, b.color)
      satellites.forEach((p) =>
        connect(
          b.x,
          b.bottom + 6,
          p.x,
          p.y,
          -Math.abs(p.x - b.x) * 0.13,
          p.muted ? '#9299ad' : p.color,
          p.muted,
        ),
      )
      restart()
    }
    function tick(time: number) {
      if (document.hidden) return
      paint.draw(time, media.matches)
      links.forEach((draw) => draw(time))
      if (!media.matches) frame = requestAnimationFrame(tick)
    }
    function restart() {
      cancelAnimationFrame(frame)
      tick(performance.now())
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    root.querySelectorAll('[data-role]').forEach((node) => observer.observe(node))
    document.addEventListener('visibilitychange', restart)
    media.addEventListener('change', restart)
    return () => {
      observer.disconnect()
      paint.set(null)
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', restart)
      media.removeEventListener('change', restart)
    }
  }, [value, dark, lang])
  function node(key: string, i: number) {
    const route = value.routes[key]
    const inherited = i >= 0 && !route
    const models =
      i === -2 ? (value.planner === 'caller' ? [] : [value.planner]) : (route ?? value.executor)?.pool || []
    const text =
      i === -2 && value.planner === 'caller'
        ? t('caller')
        : inherited
          ? t('defaultRoute')
          : models.length
            ? modelName(models[0].model) + (models.length > 1 ? ' +' + (models.length - 1) : '')
            : t('pickExecutor')
    return (
      <Button
        key={key}
        variant="plain"
        size="bare"
        className={s.member}
        data-role={key}
        data-default={inherited}
        title={models.map((m) => m.model).join(', ')}
        style={ink(inherited ? '#969dad' : i === -2 ? '#548af7' : i === -1 ? '#15b397' : colors[i])}
        onClick={() => edit(key)}
      >
        <span className={s.badge}>
          <Icon name={key} size={i < 0 ? 29 : 22} />
        </span>
        <strong>{t(key)}</strong>
        <span>{text}</span>
      </Button>
    )
  }
  return (
    <div className={s.network}>
      <canvas ref={canvas} aria-hidden />
      <div>
        {node('planning', -2)}
        {node('execution', -1)}
      </div>
      <div>{types.map(node)}</div>
    </div>
  )
}

function Rules({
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

export function Topology({ projects, visible, jump }: { projects: string[]; visible: boolean; jump?: { key: string; project?: string } }) {
  const { host } = useStudio()
  const [scope, setScope] = useState(''),
    [draft, change] = useState<Profile>(),
    [saved, save] = useState<Profile>()
  const [dialog, open] = useState(''),
    [catalog, models] = useState<string[]>([])
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const workspace = useRef<HTMLDivElement>(null)
  const [query, search] = useState('')
  const path = /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(query.trim()) ? query.trim() : ''
  const [pendingScope, askScope] = useState<string>()
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const patch = (next: Partial<Profile>) => {
    fail('')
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
    fail('')
    close()
    try {
      const { profile: p } = await call<{ profile: Policy }>('policy', { cwd: cwd || undefined }, signal)
      if (signal.aborted) return
      setScope(cwd)
      change(profile(p))
      save(profile(p))
    } catch (e) {
      if (!signal.aborted) fail(message(e))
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
    if (!draft.executor?.pool.length && draft.mode !== 'off') return fail(t('needDefaultExecutor'))
    wait(true)
    fail('')
    try {
      const p = profile(
        await call<Policy>('configure', { cwd: scope || undefined, profile: draft }, host.signal),
      )
      save(p)
      change(p)
      host.refresh()
    } catch (e) {
      fail(message(e))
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
          <div className={s.controls} inert={busy}>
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
            <span className={s.spacer} />
            <Hooks />
            <Button onClick={() => open('rules')}>
              <Icon name="rules" />
              {t('limits')}
            </Button>
          </div>
          {jump && (jump.project ?? '') === scope && <small style={{ textAlign: 'center' }}>{t(jump.key)} · {t('futureOnly')}</small>}
          <div className={s.topology} inert={busy}>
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
            <div className={s.save}>
              <span>{t('unsaved')}</span>
              <Button
                disabled={busy}
                onClick={() => {
                  change(saved)
                  fail('')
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
              <div className={s.spotlight}>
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
