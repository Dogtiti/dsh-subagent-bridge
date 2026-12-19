import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Combobox as ComboboxPrimitive } from '@base-ui/react/combobox'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { Button, SearchField } from './Controls'
import { Icon } from './Icon'
import { t } from '@/i18n'
import { cn } from './utils'
import s from '@/styles/studio.module.css'

export type Option = {
  value: string
  label: string
  detail?: string
  group?: string
  disabled?: boolean
  selected?: boolean
}

type ListProps = {
  label: string
  items: Option[]
  onPick: (value: string) => void
  query: string
  search: (value: string) => void
  placeholder?: string
  selected?: string
  filter?: boolean
}

// Inline shadcn combobox, shared by Spotlight, project scope and short lists.
// Base UI manages focus, active descendants, keyboard selection and scrolling.
export function CommandList({
  label,
  items,
  onPick,
  query,
  search,
  placeholder,
  selected,
  filter = true,
}: ListProps) {
  const q = query.trim().toLowerCase()
  const choices =
    filter && q
      ? items.filter((o) => [o.label, o.detail, o.group].join(' ').toLowerCase().includes(q))
      : items
  return (
    <ComboboxPrimitive.Root
      inline
      open
      autoHighlight
      filter={null}
      items={choices.map((o) => o.value)}
      value={selected ?? null}
      inputValue={query}
      onInputValueChange={(value, event) => {
        if (event.reason === 'input-change' || event.reason === 'input-clear') search(value)
      }}
      onValueChange={(value) => {
        if (value !== null) onPick(value)
      }}
    >
      <SearchField>
        <ComboboxPrimitive.Input
          data-slot="combobox-input"
          data-initial-focus=""
          autoComplete="off"
          className="dsb:min-w-0 dsb:w-full dsb:text-foreground"
          aria-label={label}
          placeholder={placeholder || label}
        />
      </SearchField>
      <ComboboxPrimitive.List
        data-slot="combobox-list"
        aria-label={label}
        className="dsb:min-h-0 dsb:overflow-y-auto dsb:overscroll-contain dsb:mt-1"
      >
        {choices.map(({ value, label, group, detail, disabled, selected: checked }, i) => (
          <div key={value} role="presentation">
            {group && choices[i - 1]?.group !== group && (
              <small className="dsb:block dsb:px-3 dsb:pt-3 dsb:pb-1">{group}</small>
            )}
            <ComboboxPrimitive.Item
              data-slot="combobox-item"
              value={value}
              index={i}
              disabled={disabled}
              className="dsb:flex dsb:items-center dsb:gap-2 dsb:rounded-md dsb:px-3 dsb:py-2 dsb:cursor-pointer dsb:data-highlighted:bg-accent dsb:data-disabled:opacity-50"
            >
              <span className="dsb:flex-1 dsb:min-w-0">
                <span className="dsb:block dsb:truncate">{label}</span>
                {detail && (
                  <small className={s.path} title={detail}>
                    <bdi dir="ltr">{detail}</bdi>
                  </small>
                )}
              </span>
              {(checked || selected === value) && <Icon name="check" size={15} />}
            </ComboboxPrimitive.Item>
          </div>
        ))}
      </ComboboxPrimitive.List>
      {!choices.length && (
        <small role="status" className="dsb:block dsb:p-3">
          {t('noMatches')}
        </small>
      )}
    </ComboboxPrimitive.Root>
  )
}

type PickerProps = Pick<ListProps, 'label' | 'items' | 'onPick' | 'placeholder'> & {
  value: string
  icon?: string
  disabled?: boolean
  children?: ReactNode
  compact?: boolean
}

export function Picker({ value, items, label, icon, disabled, children, compact, ...props }: PickerProps) {
  const anchor = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLDivElement>(null)
  const [open, show] = useState(false),
    [query, search] = useState('')
  const id = useId()
  useLayoutEffect(() => {
    if (!open) return
    const trigger = anchor.current!,
      el = popup.current!
    const root = trigger.closest<HTMLElement>('[data-studio]')!
    let disposed = false,
      sequence = 0
    const stop = autoUpdate(trigger, el, async () => {
      const current = ++sequence
      const result = await computePosition(trigger, el, {
        strategy: 'fixed',
        placement: 'bottom-end',
        middleware: [
          offset(6),
          flip({ boundary: root, padding: 8 }),
          shift({ boundary: root, padding: 8 }),
          size({
            boundary: root,
            padding: 8,
            apply({ availableHeight, availableWidth }) {
              if (!disposed && current === sequence) {
                el.style.maxHeight = Math.min(356, availableHeight) + 'px'
                el.style.maxWidth = availableWidth + 'px'
              }
            },
          }),
        ],
      })
      if (!disposed && current === sequence)
        Object.assign(el.style, { left: result.x + 'px', top: result.y + 'px', opacity: '1' })
    })
    el.querySelector('input')?.focus({ preventScroll: true })
    return () => {
      disposed = true
      stop()
      el.style.opacity = ''
    }
  }, [open])
  return (
    <>
      <Button
        ref={anchor}
        size={compact ? 'compact' : 'default'}
        variant={compact ? 'secondary' : 'ghost'}
        data-picker="" className={s.picker}
        aria-label={label}
        aria-haspopup="listbox"
        disabled={disabled}
        popoverTarget={id}
        aria-expanded={open}
        aria-controls={id}
      >
        {icon && <Icon name={icon} />}
        <span className="dsb:truncate">{children ?? items.find((o) => o.value === value)?.label}</span>
        <Icon name="down" size={13} />
      </Button>
      <div
        id={id}
        ref={popup}
        popover="auto"
        data-slot="combobox-content"
        className={cn(s.popover, 'dsb:rounded-lg dsb:bg-background dsb:text-foreground dsb:p-1.5')}
        style={{ width: compact ? 218 : 350 }}
        onToggle={(e) => {
          show(e.newState === 'open')
          search('')
        }}
        onBlur={(e) => {
          if (
            e.relatedTarget &&
            !e.currentTarget.contains(e.relatedTarget) &&
            e.relatedTarget !== anchor.current
          )
            e.currentTarget.hidePopover()
        }}
      >
        {open && (
          <CommandList
            items={items}
            label={label}
            placeholder={props.placeholder || t('searchOptions')}
            selected={value}
            query={query}
            search={search}
            onPick={(v) => {
              popup.current?.hidePopover()
              anchor.current?.focus({ preventScroll: true })
              props.onPick(v)
            }}
          />
        )}
      </div>
    </>
  )
}
