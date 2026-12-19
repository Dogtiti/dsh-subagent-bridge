import { useEffect, useRef, useLayoutEffect } from 'react'
import type { Member } from '@/graphics/orbit'

export function useInspector(
  selected: number | undefined,
  receipt: boolean,
  clear: () => void,
  members: Map<number, Member>,
) {
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (selected == null && !receipt) return
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !detailOpen()) clear()
    }
    const detailOpen = () => !!panel.current?.closest('[data-studio]')?.querySelector('dialog[open]')
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [selected, receipt])
  useLayoutEffect(() => {
    if (selected == null || !panel.current) return
    const badge = members.get(selected)?.badge
    if (!badge) return
    const node = panel.current
    const sky = node.parentElement!
    function place() {
      const rect = sky.getBoundingClientRect(),
        b = badge!.getBoundingClientRect()
      const x = b.left + b.width / 2 - rect.left,
        y = b.top + b.height / 2 - rect.top
      // Measure the free lanes, not just the canvas midpoint. Prefer the
      // upstream side when both fit, leaving the downstream paths visible.
      let start = 10, end = rect.width - 10
      for (const member of members.values()) {
        const box = member.node.getBoundingClientRect()
        if (box.right < b.left) start = Math.max(start, box.right - rect.left + 10)
        if (box.left > b.right) end = Math.min(end, box.left - rect.left - 10)
      }
      const radius = b.width / 2 + 11
      const gap = radius + 22
      const before = x - gap - start, after = end - x - gap
      const minWidth = 260
      const right = before < minWidth && after > before
      const room = right ? after : before
      const dock = rect.width <= 760 || room < minWidth
      node.toggleAttribute('data-docked', dock)
      node.style.maxWidth = dock ? '' : Math.floor(room) + 'px'
      if (dock) return
      const width = node.offsetWidth
      const desired = right ? x + gap : x - gap - width
      const left = Math.max(10, Math.min(rect.width - width - 10, desired))
      const reach = Math.max(0, (right ? left - x : x - left - width) - radius)
      const top = Math.max(10, Math.min(rect.height - node.offsetHeight - 10, y - node.offsetHeight / 2))
      node.style.left = left + 'px'
      node.style.top = top + 'px'
      node.style.setProperty('--edge', (right ? -reach : width) + 'px')
      node.style.setProperty('--reach', reach + 'px')
      node.style.setProperty('--dy', y - top + 'px')
    }
    const observer = new ResizeObserver(place)
    observer.observe(node)
    observer.observe(sky)
    place()
    // On a narrow panel the inspector is docked below the canvas.
    if (node.hasAttribute('data-docked')) node.scrollIntoView({ block: 'nearest' })
    return () => observer.disconnect()
  }, [selected, members])
  return panel
}
