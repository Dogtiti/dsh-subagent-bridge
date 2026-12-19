import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { t } from '@/i18n'
import { Button } from './Controls'
import { Icon } from './Icon'
import s from '@/styles/studio.module.css'

// shadcn Dialog and Sheet share the native top layer. showModal gives us
// focus containment without portalling to body or marking other DSH slots.
export function Modal({
  title,
  children,
  close,
  drawer = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  drawer?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null),
    outside = useRef(false)
  const titleId = useId()
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    ;(el.querySelector<HTMLElement>('[data-initial-focus]') ?? el).focus({ preventScroll: true })
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={drawer ? s.drawer : s.modal}
      data-slot={drawer ? 'sheet-content' : 'dialog-content'}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.stopPropagation()
        e.preventDefault()
        close()
      }}
      onPointerDown={(e) => {
        outside.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (outside.current && e.target === e.currentTarget) close()
      }}
    >
      <section className="dsb:flex dsb:flex-col dsb:gap-4 dsb:overflow-auto dsb:overscroll-contain dsb:bg-background dsb:p-6">
        <header data-slot="dialog-header" className="dsb:flex dsb:items-center dsb:justify-between dsb:gap-3">
          <strong data-slot="dialog-title" id={titleId}>
            {title}
          </strong>
          <Button
            data-slot="dialog-close"
            variant="secondary"
            size="icon"
            aria-label={t('dismiss')}
            onClick={close}
          >
            <Icon name="close" />
          </Button>
        </header>
        {children}
      </section>
    </dialog>
  )
}

export function Confirm({
  text,
  label,
  onConfirm,
  close,
}: {
  text: string
  label: string
  onConfirm: () => void
  close: () => void
}) {
  return (
    <Modal title={label} close={close}>
      <p>{text}</p>
      <footer>
        <Button data-initial-focus="" onClick={close}>
          {t('discard')}
        </Button>
        <Button variant="default" onClick={onConfirm}>
          {t('confirmAction')}
        </Button>
      </footer>
    </Modal>
  )
}
