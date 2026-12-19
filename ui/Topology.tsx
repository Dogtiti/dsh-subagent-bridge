import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { call, message } from './runtime'
import { colors, folder, Icon, ink, Modal, modelName, useStudio } from './shared'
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
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const { host, lang } = useStudio()
  async function check(action: string, signal = host.signal) {
    if (action === 'remove' && !confirm(t('removePrompt'))) return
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
      <button
        className={s.health}
        title={t(health)}
        onClick={() => open(true)}
        style={ink(error || info?.issue ? '#e96363' : seen ? '#22bd87' : '#e8a342')}
      >
        <i />
        Codex Hook
        <Icon name="down" size={13} />
      </button>
      {show && (
        <Modal title="Codex Hook" close={() => open(false)}>
          <strong>{t(health)}</strong>
          {error || info?.issue ? (
            <p className={s.error}>{error || diagnostic(info?.issue)}</p>
          ) : (
            <p>
              {seen
                ? t('seen', new Date(seen).toLocaleString(lang))
                : t(stale ? 'updateHelp' : installed ? 'trust' : 'setupHelp')}
            </p>
          )}
          <p>{t('hookScope')}</p>
          <footer>
            <button disabled={busy} onClick={() => check('status')}>
              {t('checkHooks')}
            </button>
            {installed && (
              <button disabled={busy} onClick={() => check('remove')}>
                {t('remove')}
              </button>
            )}
            {(!installed || stale) && (
              <button
                className={s.primary}
                disabled={busy || !!error || !!info?.issue}
                onClick={() => check('install')}
              >
                {t(stale ? 'update' : 'installHooks')}
              </button>
            )}
          </footer>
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
        connect(b.x, b.bottom + 6, p.x, p.y, -Math.abs(p.x - b.x) * 0.13, p.muted ? '#9299ad' : p.color, p.muted),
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
      <button
        key={key}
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
      </button>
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
          <span className={s.segment}>
            <button disabled={value[key] <= (i ? 0 : 1)} onClick={() => patch({ [key]: value[key] - 1 })}>
              −
            </button>
            <strong>{value[key]}</strong>
            <button disabled={value[key] >= (i ? 5 : 32)} onClick={() => patch({ [key]: value[key] + 1 })}>
              +
            </button>
          </span>
        </div>
      ))}
      {(['independentReview', 'escalate'] as const).map((key, i) => (
        <label className={s.line} key={key}>
          {t(i ? 'escalate' : 'independent')}
          <input type="checkbox" checked={!!value[key]} onChange={(e) => patch({ [key]: e.target.checked })} />
        </label>
      ))}
      <p>{t(value.mode + 'Help')}</p>
      <footer>
        <button className={s.primary} onClick={close}>
          {t('applyEdit')}
        </button>
      </footer>
    </Modal>
  )
}

export function Topology({ projects, visible }: { projects: string[]; visible: boolean }) {
  const { host } = useStudio()
  const [scope, setScope] = useState(''),
    [draft, change] = useState<Profile>(),
    [saved, save] = useState<Profile>()
  const [dialog, open] = useState(''),
    [catalog, models] = useState<string[]>([])
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const patch = (next: Partial<Profile>) => {
    fail('')
    change({ ...draft!, ...next })
  }
  const close = () => open('')
  async function load(cwd: string, signal = host.signal) {
    if (dirty && !confirm(t('discardPrompt'))) return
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
    void load('', controller.signal)
    void call<string[]>('models', {}, controller.signal)
      .then(models)
      .catch(() => {})
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!visible || busy || !draft) return
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !dialog) {
        event.preventDefault()
        open('execution')
      }
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [visible, dialog, busy, draft])
  if (!visible) return null
  async function commit() {
    if (!draft || busy) return
    if (!draft.executor?.pool.length && draft.mode !== 'off') return fail(t('needDefaultExecutor'))
    wait(true)
    fail('')
    try {
      const p = profile(await call<Policy>('configure', { cwd: scope || undefined, profile: draft }, host.signal))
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
    <div className={s.workspace}>
      {error && (
        <div className={s.error} role="alert">
          {error} {!draft && <button onClick={() => load(scope)}>{t('retryLoad')}</button>}
        </div>
      )}
      {draft && (
        <>
          <div className={s.controls} inert={busy}>
            <button onClick={() => open('scope')} title={scope || t('scope')}>
              <Icon name="folder" />
              {scope ? folder(scope) : t('allProjects')}
              <Icon name="down" size={13} />
            </button>
            <div className={s.segment} aria-label={t('mode')}>
              {modes.map((m) => (
                <button
                  key={m}
                  title={t(m + 'Help')}
                  aria-pressed={draft.mode === m}
                  onClick={() => patch({ mode: m })}
                >
                  {t(m)}
                </button>
              ))}
            </div>
            <span className={s.spacer} />
            <Hooks />
            <button onClick={() => open('rules')}>
              <Icon name="rules" />
              {t('limits')}
            </button>
          </div>
          <div className={s.topology} inert={busy}>
            <Network value={draft} edit={open} />
            {extra.length > 0 && (
              <div className={s.tools}>
                {extra.map((k) => (
                  <button key={k} onClick={() => open(k)}>
                    {k}
                  </button>
                ))}
              </div>
            )}
          </div>
          {dirty && (
            <div className={s.save}>
              <span>{t('unsaved')}</span>
              <button
                disabled={busy}
                onClick={() => {
                  change(saved)
                  fail('')
                }}
              >
                {t('reset')}
              </button>
              <button disabled={busy} className={s.primary} onClick={commit}>
                {t('save')}
              </button>
            </div>
          )}
          {dialog === 'scope' ? (
            <Modal title={t('scope')} close={close}>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void load(String(new FormData(e.currentTarget).get('root')).trim())
                }}
              >
                <input
                  type="text"
                  autoFocus
                  name="root"
                  defaultValue={scope}
                  placeholder={t('projectPath')}
                  list="bridge-studio-projects"
                />
                <datalist id="bridge-studio-projects">
                  {projects.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
                <footer>
                  <button type="button" onClick={() => load('')}>
                    {t('allProjects')}
                  </button>
                  <button className={s.primary}>{t('load')}</button>
                </footer>
              </form>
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
