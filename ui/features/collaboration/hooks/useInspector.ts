import { useEffect, useRef } from 'react'

export function useInspector(selected: number | undefined, receipt: boolean, clear: () => void) {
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
  return panel
}
