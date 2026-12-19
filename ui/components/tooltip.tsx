import { useLayoutEffect, useRef } from 'react'
import { computePosition, flip, offset, shift } from '@floating-ui/dom'

// One hint surface per Studio. Reuse the combobox positioner without
// allocating a floating tree or mounting a portal outside the plugin.
export function Tooltip() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!,
      container = el.closest<HTMLElement>('[data-studio]')!
    const events = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let target: HTMLElement | null = null
    function close() {
      clearTimeout(timer)
      target = null
      if (el.matches(':popover-open')) el.hidePopover()
    }
    function enter(event: Event) {
      const trigger = (event.target as Element).closest<HTMLElement>('[data-tooltip]')
      if (!trigger || trigger === target) return
      if (event.type === 'focusin' && !trigger.matches(':focus-visible')) return
      if (event instanceof PointerEvent && event.pointerType === 'touch') return
      close()
      target = trigger
      timer = setTimeout(async () => {
        if (!trigger.isConnected || trigger !== target) return close()
        el.textContent = trigger.dataset.tooltip!
        el.style.opacity = '0'
        el.showPopover()
        const { x, y } = await computePosition(trigger, el, {
          strategy: 'fixed',
          placement: 'top',
          middleware: [offset(7), flip(), shift({ padding: 8 })],
        })
        if (trigger === target) Object.assign(el.style, { left: x + 'px', top: y + 'px', opacity: '1' })
      }, 420)
    }
    const options = { signal: events.signal, capture: true }
    for (const name of ['focusin', 'pointerover']) container.addEventListener(name, enter, options)
    for (const name of ['focusout', 'pointerout', 'pointerdown', 'keydown', 'scroll'])
      container.addEventListener(name, close, options)
    return () => {
      events.abort()
      close()
    }
  }, [])
  return (
    <div
      ref={ref}
      role="tooltip"
      popover="manual"
      data-slot="tooltip-content"
      className="dsb:fixed dsb:inset-auto dsb:m-0 dsb:max-w-[280px] dsb:rounded-md dsb:bg-primary dsb:text-primary-foreground dsb:text-[12px] dsb:px-3 dsb:py-1.5 dsb:[overflow-wrap:anywhere] dsb:pointer-events-none dsb:[border:none]"
    />
  )
}
