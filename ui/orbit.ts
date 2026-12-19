import type { Cue } from './replay.js'

export type Member = {
  node: HTMLElement
  badge: Element
  ink: string
  color: string
  busy: boolean
  label: string
}
type Scene = { members: Map<number, Member>; links: number[][]; cues: Cue[]; dark: boolean; focus?: Set<number>; preview?: boolean }
type Point = {
  x: number
  y: number
  r: number
  bottom: number
  textWidth: number
  wave?: { ink: string; strand: CanvasGradient; highlight: CanvasGradient; particle: CanvasGradient }
}
type Route = { at(u: number): number[]; line(): void; b: Point; side: number; below: boolean }
type Paint = string | CanvasGradient

// One canvas for the transfer paths. The DOM owns all hit targets and text.
// Only a new roster or a resize requires reading the node geometry.
const { PI, sin, cos, min, max } = Math
const tau = 2 * PI
const clamp = (n: number) => max(0, min(1, n))
const travel = 1120
const labelHeight = 25

export function labelClearance(p: Point, mid: number, top: number, width: number) {
  // Distance to the nearest point on the file tag, including the badge's focus ring.
  const dx = Math.abs(mid - p.x) - width / 2
  const dy = max(top - p.y, p.y - top - labelHeight)
  const ring = Math.hypot(max(0, dx), max(0, dy)) - p.r - 7
  const text = max(dx - p.textWidth / 2, top - p.bottom, p.y + p.r + 5 - top - labelHeight)
  return min(ring, text)
}

export function orbit(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!
  let scene: Scene | null, width: number, height: number, stars: Path2D, dark: boolean, time = 0, still = false
  const points = new Map<number, Point>()
  const paths = new Map<string, Route>()
  const resize = new ResizeObserver(measure)

  function measure() {
    if (!scene) return
    const bounds = canvas.getBoundingClientRect()
    width = bounds.width
    height = bounds.height
    if (!width || !height) return
    const scale = min(window.devicePixelRatio || 1, 1.5)
    const w = Math.round(width * scale), h = Math.round(height * scale)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.lineCap = 'round'
    stars = new Path2D()
    for (let n = 1; n < min(680, width * height / 1380); n++) {
      const x = (n * .618034 % 1) * width, y = (n * .754878 % 1) * height
      const r = .4 + .55 * (n % 7) / 6
      stars.moveTo(x + r, y)
      stars.arc(x, y, r, 0, tau)
    }
    points.clear()
    paths.clear()
    for (const [id, { badge, node }] of scene.members) {
      const r = badge.getBoundingClientRect()
      const box = node.getBoundingClientRect()
      points.set(id, {
        x: r.x + r.width / 2 - bounds.x, y: r.y + r.height / 2 - bounds.y, r: r.width / 2,
        bottom: box.bottom - bounds.y, textWidth: min(232, box.width),
      })
    }
    const edge = scene.links.find(([a]) => a === -1) ?? scene.links[0]
    const mark = edge ? path(edge[0], edge[1])?.at(.46) : [width/2, height/2]
    if (mark) {
      canvas.parentElement!.style.setProperty('--mx', mark[0] + 'px')
      canvas.parentElement!.style.setProperty('--my', mark[1] + 'px')
    }
    draw(time, still)
  }
  function dot(x: number, y: number, radius: number, ink: Paint) {
    ctx.fillStyle = ink
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, tau)
    ctx.fill()
  }
  function stroke(ink: Paint, size: number) {
    ctx.strokeStyle = ink
    ctx.lineWidth = size
    ctx.stroke()
  }
  function light(x: number, y: number, radius: number, ink: string) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius)
    gradient.addColorStop(0, ink + '99')
    gradient.addColorStop(.32, ink + '35')
    gradient.addColorStop(1, ink + '00')
    dot(x, y, radius, gradient)
  }

  // A small silk wave follows the working agents. Its phase is tied to
  // playback time, so seeking and pausing also freeze the orbit.
  function wave(p: Point, ink: string, phase: number, strength: number) {
    const r = p.r
    // Fade the orbit into the gap below the badge, before the first line of text.
    if (p.wave?.ink !== ink) {
      const fade = (color: string) => {
        const gradient = ctx.createLinearGradient(0, r * .5, 0, r + 10)
        gradient.addColorStop(0, color)
        gradient.addColorStop(1, 'transparent')
        return gradient
      }
      p.wave = { ink, strand: fade(ink + '56'), highlight: fade('#bdeaff78'), particle: fade(ink + 'bd') }
    }
    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.globalAlpha = strength
    light(0, 0, 4.2 * r, ink)
    ctx.scale(1 + strength * .22, 1)
    for (let j = 0; j < 14; j++) {
      const offset = j / 14 * tau
      ctx.beginPath()
      for (let i = 0; i <= 76; i++) {
        const a = i * tau / 76
        const b = 3 * a + offset + phase * 1.2
        const radius = r * (1.52 + .24 * sin(b) + .12 * sin(2 * a - phase) + .12 * sin(4 * a - offset))
        const z = r * .44 * cos(2 * a + offset - phase)
        ctx.lineTo(radius * cos(a) + .48 * z, radius * sin(a) + .67 * z)
      }
      stroke(j % 4 ? p.wave.strand : p.wave.highlight, j % 4 ? .7 : 1.1)
    }
    for (let n = 0; n < 52; n++) {
      const angle = n * 2.4 + phase * .42
      const radius = r * (1.9 + .55 * sin(n * 7 + phase))
      dot(cos(angle) * radius, sin(angle) * radius, n % 5 ? .7 : 1.2, p.wave.particle)
    }
    ctx.restore()
  }

  function path(from: number, to: number) {
    const key = from + ':' + to
    if (paths.has(key)) return paths.get(key)
    const a = points.get(from), b = points.get(to)
    if (!a || !b || a === b) return
    const dx = b.x - a.x, dy = b.y - a.y
    let x = a.x + dx / 2, y = a.y + dy / 2
    // Use the gap between two stations for the return journey. In a
    // single-column layout, the outer margin is the only clear route.
    const vertical = Math.abs(dx) < 2
    const across = width > 680 && Math.abs(dy) < 2 && Math.abs(dx) > width * .54
    const between = across && points.size === 4
    if (vertical) {
      const bend = width <= 680 && Math.abs(dy) > height * .55 ? width * .88 : min(320, width * .38, 120 + Math.abs(dy) * .48)
      x += bend * (x > width * .56 ? -1 : 1)
    } else if (Math.abs(dy) < 2) {
      y -= min(height * .36, Math.abs(dx) * .27)
      if (between) y = height - a.y - 14
    } else if (width > 680) {
      y += Math.sign(y - height / 2) * min(78, Math.abs(dx) * .22)
    } else {
      // On stacked rows, leave the upper badge sideways to clear its caption.
      const top = dy > 0 ? a : b, bottom = dy > 0 ? b : a
      x = bottom.x
      y = top.y - min(38, Math.abs(dy) * .18)
    }
    const at = (u: number) => {
      const v = 1 - u
      return [a.x*v*v + 2*x*u*v + b.x*u*u, a.y*v*v + 2*y*u*v + b.y*u*u]
    }
    const line = () => {
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.quadraticCurveTo(x, y, b.x, b.y)
    }
    const result = { at, line, b, side: vertical ? Math.sign(x - a.x) : 0, below: between }
    paths.set(key, result)
    return result
  }

  function pulse(p: Point, ink: string, u: number) {
    ctx.save()
    ctx.globalAlpha = (1 - u) ** 2
    ctx.beginPath()
    ctx.arc(p.x, p.y, p.r * (1 + 1.85 * u), 0, tau)
    stroke(ink, 2.5 - u)
    ctx.restore()
  }

  function transfer(route: Route, ink: string, age: number, label?: string) {
    const { at, line, b } = route
    const u = clamp(age / travel)
    ctx.save()
    ctx.globalAlpha = still ? .82 : .72 * clamp((travel + 460 - age) / 620) * clamp(age / 160)
    line()
    stroke(ink, 1.6)
    if (still) {
      const [x, y] = at(.55), [a, c] = at(.54)
      ctx.translate(x, y)
      ctx.rotate(Math.atan2(y - c, x - a))
      ctx.beginPath()
      ctx.moveTo(-7, -5)
      ctx.lineTo(0, 0)
      ctx.lineTo(-7, 5)
      stroke(ink, 2)
      ctx.restore()
      return
    }
    ctx.restore()
    if (age > travel * .8) pulse(b, ink, clamp((age - travel * .8) / 680))
    if (u >= 1) return
    const v = u - .48 * sin(tau * u) / tau
    const [x, y] = at(v)
    ctx.save()
    ctx.globalAlpha = min(1, (1 - u) * 6, u * 8)
    // Several fine strands converge on a single packet, with a short trail.
    for (let j = -4; j <= 4; j++) {
      ctx.beginPath()
      for (let n = 0; n <= 26; n++) {
        const q = n / 26
        const [px, py] = at(max(0, v - q * .43))
        const z = sin(q * PI) * j * 2.7
        ctx.lineTo(px + z * cos(u * 9 + q * 3), py + z * sin(u * 8 - q * 4))
      }
      stroke(j ? ink + '59' : ink, j ? 1 : 2.3)
    }
    light(x, y, 32, ink)
    dot(x, y, 7, ink)
    dot(x, y, 4.5, '#fff')
    if (label && width > 680) {
      ctx.globalAlpha *= clamp(min(v, 1 - v) * 7 - .65)
      ctx.font = '600 12px system-ui, sans-serif'
      const title = label.length > 21 ? label.slice(0, 10) + '…' + label.slice(-9) : label
      const w = min(166, ctx.measureText(title).width + 24)
      const top = route.side ? y - 12 : route.below || y < 54 ? y + 13 : y - 38
      const mid = max(w/2 + 4, min(width - w/2 - 4, x + route.side * (w/2 + 16)))
      // All hit boxes were cached at resize.
      for (const p of points.values()) {
        ctx.globalAlpha *= clamp(labelClearance(p, mid, top, w) / 16)
      }
      ctx.fillStyle = ink
      ctx.beginPath()
      ctx.roundRect(mid - w / 2, top, w, labelHeight, 7)
      ctx.fill()
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = dark ? '#051124' : '#fff'
      ctx.fillText(title, mid, top + labelHeight / 2, w - 16)
    }
    ctx.restore()
  }

  function draw(ms: number, reduced: boolean) {
    time = ms
    still = reduced
    if (!scene || !width || !height || document.hidden) return
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = dark ? '#a5ceff55' : '#526ca43a'
    ctx.fill(stars)
    const phase = still ? 0 : time / 840
    const { focus, preview } = scene
    const coral = '#f47372', green = '#1ac794'
    ctx.save()
    ctx.translate(width/2,height/2)
    if (scene.links.length) for (const r of [.22,.34,.46,.58]) {
      ctx.beginPath()
      ctx.ellipse(0,0,width*r,height*r*.84,-.18,0,tau)
      stroke(dark ? '#afc9ff15' : '#576d9c1a',.75)
    }
    ctx.restore()
    for (const [from, to] of scene.links) {
      const route = path(from, to)
      if (!route) continue
      const selected = focus?.has(from) && focus.has(to)
      route.line()
      ctx.save()
      if (selected && preview) {
        ctx.setLineDash([6,6])
        ctx.lineDashOffset = -phase * 16
        stroke(coral, 1.65)
        const [x,y] = route.at(still ? .5 : phase * .32 % 1)
        light(x,y,22,coral)
        dot(x,y,2.8,coral)
      } else {
        const color = scene.members.get(to)!.color
        stroke(color + (selected ? 'cb' : focus ? '24' : '79'), selected ? 1.5 : 1)
      }
      ctx.restore()
    }
    for (const [id, point] of points) {
      const member = scene.members.get(id)!
      if (focus && !focus.has(id)) continue
      light(point.x, point.y, point.r * 2.8, member.ink)
      let strength = member.busy ? 1 : 0
      if (!still) {
        for (const cue of scene.cues) {
          if (cue.event.index !== id || time < cue.time) continue
          const ramp = clamp((time - cue.time) / 440)
          if (cue.event.kind === 'start') strength = ramp
          if (cue.event.kind === 'finish') strength = 1 - ramp
        }
      }
      if (id === -1) strength = .78
      if (strength > 0) wave(point, member.ink, phase + id, strength)
    }
    for (const cue of scene.cues) {
      const age = time - cue.time
      if (age < 0 || age > travel + 460) continue
      const { event, paths, color: ink, label } = cue
      if (preview) continue
      if (cue.verdict === 'accept') {
        if (!still && age < travel) for (const id of points.keys()) {
          const route = path(id, -1)
          if (route) transfer(route, green, age)
        }
        continue
      }
      if (!still && age < 850) {
        const p = points.get(event.index ?? -1)
        if (p && event.kind !== 'start') pulse(p, ink, age / 850)
      }
      for (const [from, to] of paths) {
        if (focus && (!focus.has(from) || !focus.has(to))) continue
        const route = path(from, to)
        if (route && event.kind === 'revise') transfer(route, coral, age)
        else if (route) transfer(route, paths.length > 1 ? scene.members.get(from)!.color : ink, age,
          paths.length > 1 ? scene.members.get(from)!.label : label)
      }
    }
  }

  return {
    set(next: Scene | null) {
      dark = next?.dark ?? false
      const changed = next?.members !== scene?.members
      scene = next
      if (!scene) resize.disconnect()
      else if (changed) {
        resize.observe(canvas)
        measure()
      }
    },
    draw,
  }
}
