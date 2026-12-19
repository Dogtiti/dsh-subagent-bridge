import { useRef, useLayoutEffect } from 'react'
import { useStudio } from '@/app/context'
import { t } from '@/i18n'
import { modelName } from '@/lib/format'
import { ink, colors } from '@/lib/palette'
import { Button } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import { orbit } from '@/graphics/orbit'
import { types, type Profile } from '../model'
import nodeStyle from '@/graphics/orbit.module.css'
import styles from '../topology.module.css'

export function Network({ value, edit }: { value: Profile; edit: (role: string) => void }) {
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
        className={nodeStyle.member}
        data-role={key}
        data-default={inherited}
        title={models.map((m) => m.model).join(', ')}
        style={ink(inherited ? '#969dad' : i === -2 ? '#548af7' : i === -1 ? '#15b397' : colors[i])}
        onClick={() => edit(key)}
      >
        <span data-badge="" className={nodeStyle.badge}>
          <Icon name={key} size={i < 0 ? 29 : 22} />
        </span>
        <strong>{t(key)}</strong>
        <span>{text}</span>
      </Button>
    )
  }
  return (
    <div className={styles.network}>
      <canvas ref={canvas} aria-hidden />
      <div>
        {node('planning', -2)}
        {node('execution', -1)}
      </div>
      <div>{types.map(node)}</div>
    </div>
  )
}
