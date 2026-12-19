import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { Switch as SwitchPrimitive } from '@base-ui/react/switch'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from './utils'
import type { ComponentProps, ReactNode } from 'react'
import { Search } from 'lucide-react'
import s from '@/styles/studio.module.css'

// shadcn/ui base-nova. Keep sizing independent of state, especially on canvas anchors.
const buttonVariants = cva(
  'dsb:inline-flex dsb:min-w-0 dsb:items-center dsb:justify-center dsb:gap-2 dsb:rounded-full dsb:whitespace-nowrap dsb:disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'dsb:bg-primary dsb:text-primary-foreground dsb:enabled:hover:opacity-85',
        ghost: 'dsb:enabled:hover:bg-muted',
        secondary: 'dsb:bg-muted dsb:enabled:hover:bg-accent',
        plain: '',
      },
      size: {
        default: 'dsb:min-h-8 dsb:px-3 dsb:py-1.5',
        icon: 'dsb:size-8 dsb:shrink-0',
        compact: 'dsb:min-h-7 dsb:px-2 dsb:py-1 dsb:text-[12px]',
        bare: '',
      },
    },
    defaultVariants: { variant: 'ghost', size: 'default' },
  },
)
export function Button({
  className,
  variant,
  size,
  ...props
}: Omit<ButtonPrimitive.Props, 'className'> & VariantProps<typeof buttonVariants> & { className?: string }) {
  const { title, ...rest } = props
  return (
    <ButtonPrimitive
      data-slot="button"
      className={buttonVariants({ variant, size, className })}
      data-tooltip={title || undefined}
      aria-description={title || undefined}
      {...rest}
    />
  )
}

export function Switch({
  className,
  ...props
}: Omit<SwitchPrimitive.Root.Props, 'className'> & { className?: string }) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'dsb:inline-flex dsb:h-5 dsb:w-9 dsb:shrink-0 dsb:items-center dsb:rounded-full dsb:bg-muted-foreground dsb:p-0.5 dsb:data-checked:bg-primary',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="dsb:size-4 dsb:rounded-full dsb:bg-background dsb:transition-[margin] dsb:data-checked:ml-4"
      />
    </SwitchPrimitive.Root>
  )
}

export function Segments<T extends string>({
  label,
  value,
  items,
  onChange,
  navigation = false,
}: {
  label: string
  value: T
  items: { id: T; label: ReactNode; title?: string }[]
  onChange: (value: T) => void
  navigation?: boolean
}) {
  return (
    <ToggleGroup
      data-slot="toggle-group"
      aria-label={label}
      value={[value]}
      className={cn(
        s.segment,
        'dsb:flex dsb:max-w-full dsb:items-center dsb:gap-0.5 dsb:rounded-full dsb:bg-muted dsb:p-[3px]',
      )}
      onValueChange={([id]) => {
        if (id !== undefined) onChange(id)
      }}
    >
      {items.map((item) => (
        <Toggle
          key={item.id}
          data-tooltip={item.title}
          aria-description={item.title}
          value={item.id}
          data-slot="toggle-group-item"
          data-page={navigation ? item.id : undefined}
          onClick={navigation && value === item.id ? () => onChange(item.id) : undefined}
          aria-current={navigation && item.id === value ? 'page' : undefined}
          className="dsb:inline-flex dsb:items-center dsb:justify-center dsb:gap-2 dsb:whitespace-nowrap dsb:rounded-full dsb:min-h-7 dsb:px-3 dsb:py-1 dsb:text-[12px] dsb:text-muted-foreground dsb:hover:text-foreground dsb:aria-pressed:bg-background dsb:aria-pressed:text-foreground"
        >
          {item.label}
        </Toggle>
      ))}
    </ToggleGroup>
  )
}

export function SearchField({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <label
      data-slot="input-group"
      className={cn(
        s.search,
        'dsb:flex dsb:min-w-0 dsb:items-center dsb:gap-2 dsb:bg-muted dsb:text-muted-foreground dsb:rounded-full dsb:px-3 dsb:py-2',
        className,
      )}
    >
      <Search aria-hidden size={15} />
      {children}
    </label>
  )
}

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className={cn('dsb:min-w-0 dsb:w-full dsb:text-foreground', className)}
      {...props}
    />
  )
}
