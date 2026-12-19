import { useEffect, useState, useRef } from 'react'
import { t } from '@/i18n'
import { Button } from '@/components/ui/Controls'
import type { Actions } from '../hooks/useReplies'
import { AgentCard } from './AgentCard'
import { Delivery } from './Delivery'
import { priority } from '../agents'
import c from '../live.module.css'

export function Live(props: Actions & { focus?: string; changed: string[] }) {
  const { scene, focus, changed } = props
  const root = useRef<HTMLDivElement>(null)
  const [all, show] = useState(false)
  const order = scene.agents.map((a, i) => ({ a, i })).sort((x, y) => priority(x.a) - priority(y.a))
  const count = Math.max(4, order.filter(({ a }) => priority(a) === 0).length)
  const top = order.filter(({ a }, i) => i < count || (!!focus && a.key === focus))
  const list = all ? order : top
  useEffect(() => {
    if (!focus) return
    const node = root.current!.querySelectorAll<HTMLElement>('[data-agent]')
    Array.from(node)
      .find((n) => n.dataset.agent === focus)
      ?.scrollIntoView({ block: 'nearest' })
  }, [focus, !!focus && scene.agents.some((a) => a.key === focus)])
  return (
    <>
      <div ref={root} className={c.cards}>
        {list.map(({ a, i }) => (
          <AgentCard
            {...props}
            key={a.key ?? i}
            index={i}
            agent={a}
            changed={!!a.key && ((a.key === focus && !!a.prompt) || changed.includes(a.key))}
          />
        ))}
      </div>
      {order.length > top.length && (
        <Button onClick={() => show(!all)}>
          {all ? t('inspection') : t('otherAgents', order.length - list.length)}
        </Button>
      )}
      <Delivery {...props} />
    </>
  )
}
