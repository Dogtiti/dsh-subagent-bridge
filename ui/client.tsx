import { useSyncExternalStore } from 'react'
import { createRuntime, path, type Host } from '@/services/runtime'
import { messages } from '@/i18n'
import { Icon } from '@/components/ui/Icon'
import { Studio } from '@/app/Studio'
import './styles/tailwind.css'
import s from '@/styles/studio.module.css'

declare const __STUDIO_CSS__: string
const id = 'dsh-subagent-bridge'
export const inject = ['slots']

export function apply(ctx: Host) {
  ctx.effect(() => {
    const controller = new AbortController(),
      { signal } = controller
    let timer: ReturnType<typeof setTimeout>,
      retry = false
    let main: (() => void) | undefined, sidebar: (() => void) | undefined
    const style = document.createElement('style')
    style.textContent = __STUDIO_CSS__
    style.dataset.plugin = id
    function mount() {
      const runtime = createRuntime(ctx, signal)
      document.head.append(style)
      function Mark({ size }: { size: number }) {
        const { flowActive } = useSyncExternalStore(runtime.subscribe, runtime.snapshot)
        return (
          <span className={s.mark}>
            <Icon name="space" size={size} />
            {flowActive && <i />}
          </span>
        )
      }
      main = ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: id }, () => <Studio runtime={runtime} />),
      )
      sidebar = ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id,
            order: 30,
            label: () => messages.space[runtime.snapshot().lang === 'en' ? 1 : 0],
          },
          Mark,
        ),
      )
    }
    async function probe(n = 0) {
      let ready = false
      try {
        const res = await fetch(path + '?asset=probe', { signal })
        if (res.ok) ready = (await res.json()).enabled === true
        if (!ready && ![404, 503].includes(res.status)) return
      } catch {
        /* Retry while the owner channel starts. */
      }
      if (signal.aborted) return
      if (ready) return mount()
      if (n < 6) timer = setTimeout(() => probe(n + 1), 300 * 2 ** n)
      else retry = true
    }
    const resume = () => {
      if (!retry || document.hidden) return
      retry = false
      void probe()
    }
    window.addEventListener('online', resume, { signal })
    window.addEventListener('focus', resume, { signal })
    document.addEventListener('visibilitychange', resume, { signal })
    void probe()
    return () => {
      clearTimeout(timer)
      controller.abort()
      sidebar?.()
      main?.()
      style.remove()
    }
  }, 'subagent-bridge: Agent Studio')
}
