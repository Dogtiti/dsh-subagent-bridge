window.__ModuleLoader__.load({
  id: 'dsh-subagent-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const chinese = () => /^zh(?:-|$)/i.test(document.documentElement.lang || navigator.language)
    const label = () => (chinese() ? '任务' : 'Tasks')
    const path = 'api/subagent-bridge'

    function Tasks({ sessionLink } = {}) {
      const [failed, setFailed] = React.useState(false)
      if (failed) {
        return h(
          'div',
          { role: 'alert', style: { margin: 'auto', textAlign: 'center' } },
          h(
            'p',
            null,
            chinese()
              ? '无法加载任务面板，请检查子智能体桥是否已启用。'
              : 'Could not load Tasks. Check that the bridge is enabled.',
          ),
          h('button', { type: 'button', onClick: () => setFailed(false) }, chinese() ? '重试' : 'Retry'),
        )
      }
      // Stay on the authenticated DSH origin. Desktop blocks new dsh-app windows.
      return h('iframe', {
        ref: (frame) => {
          if (frame) frame.bridgeSession = sessionLink
        },
        src: path + '?embed=1',
        title: 'DSH Bridge · ' + label(),
        style: { border: 0, width: '100%', flex: '1 1 0', minHeight: 0, isolation: 'isolate' },
        onLoad: (event) => {
          // An HTTP error page also fires load. Only the panel boot script reveals the body.
          const doc = event.currentTarget.contentDocument
          if (!doc?.querySelector('#runs') || doc.body.hidden) setFailed(true)
        },
      })
    }

    // The host hides its entire tab bar on the standalone blank home.
    // A native dialog keeps the same authenticated panel inside DSH.
    function HomeTasks({ sessionLink } = {}) {
      const dialog = React.useRef(null)
      const [open, setOpen] = React.useState(false)
      const [zh, setZh] = React.useState(chinese)
      React.useEffect(() => {
        const observer = new MutationObserver(() => setZh(chinese()))
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
        return () => observer.disconnect()
      }, [])
      const style = {
        border: '1px solid color-mix(in srgb, currentColor 16%, transparent)',
        borderRadius: 7,
        background: 'transparent',
        color: 'inherit',
        font: 'inherit',
        cursor: 'pointer',
        padding: '6px 12px',
      }
      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            type: 'button',
            'aria-haspopup': 'dialog',
            style: { ...style, position: 'absolute', top: 12, right: 18, zIndex: 2 },
            onClick: () => {
              dialog.current.showModal()
              setOpen(true)
            },
          },
          zh ? '任务' : 'Tasks',
        ),
        h(
          'dialog',
          {
            ref: dialog,
            closedby: 'any',
            'aria-label': zh ? '任务看板' : 'Task board',
            onClose: () => setOpen(false),
            style: {
              border: 0,
              borderRadius: 12,
              padding: 0,
              width: 'min(1400px, 96vw)',
              height: '90dvh',
              colorScheme: 'light dark',
            },
          },
          open &&
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', height: '100%' } },
              h(
                'button',
                {
                  type: 'button',
                  style: { ...style, alignSelf: 'end', margin: '8px 12px 0' },
                  onClick: () => dialog.current.close(),
                },
                zh ? '关闭' : 'Close',
              ),
              h(Tasks, {
                sessionLink: (id, navigate) => {
                  const available = sessionLink(id, navigate)
                  if (available && navigate) dialog.current?.close()
                  return available
                },
              }),
            ),
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const controller = new AbortController()
          const { signal } = controller
          // Only the plugin's own frame gets this callback. Navigation uses
          // the same availability checks as DSH's scheduled-task links.
          function sessionLink(id, open = false) {
            if (signal.aborted || !enabled || typeof id !== 'string') return false
            const workspace = ctx.get?.('uiWorkspace')
            const sessions = ctx.get?.('sessions')?.list?.getSnapshot?.()
            const workspaces = ctx.get?.('workspaces')?.list?.getSnapshot?.()
            if (
              !workspace?.openSession ||
              !sessions?.ids?.includes(id) ||
              !workspaces ||
              workspaces.state === 'error' ||
              workspaces.phase === 'pending' ||
              sessions.phase === 'pending' ||
              workspaces.archivedSessionIds?.includes(id)
            )
              return false
            if (open) workspace.openSession(id)
            return true
          }
          let retry,
            detach,
            enabled = false
          const listeners = new Set()
          const subscribe = (fn) => {
            listeners.add(fn)
            return () => listeners.delete(fn)
          }
          // Mount the frame once, before the probe. Changing permissions must
          // not reparent an already mounted composer or discard a draft.
          function Frame({ children, hero }) {
            const visible = React.useSyncExternalStore(subscribe, () => enabled)
            return h(React.Fragment, null, children, hero && visible && h(HomeTasks, { sessionLink }))
          }
          const home = 'conversation.hero.frame'
          const detachHome = ctx.slots.inject(home, () =>
            ctx.slots.register({ name: home, id: 'dsh-subagent-bridge-home' }, Frame),
          )
          let recovering = false
          function resume() {
            if (!recovering || document.hidden || signal.aborted) return
            recovering = false
            void probe(0)
          }
          window.addEventListener('focus', resume, { signal })
          window.addEventListener('online', resume, { signal })
          document.addEventListener('visibilitychange', resume, { signal })
          async function probe(attempt) {
            let ready = false
            try {
              const res = await fetch(path + '?asset=probe', { signal })
              if (res.ok) ready = (await res.json()).enabled === true
              if (!ready && ![404, 503].includes(res.status)) return
            } catch {
              /* The route may still be starting. */
            }
            if (signal.aborted) return
            if (!ready) {
              // Back off during startup. After that, only retry on return to
              // the app or reconnection, never continuously poll a disabled host.
              if (attempt < 6) retry = setTimeout(() => probe(attempt + 1), 300 * 2 ** attempt)
              else recovering = true
              return
            }
            enabled = true
            for (const notify of listeners) notify()
            const name = 'conversation.view'
            detach = ctx.slots.inject(name, () =>
              ctx.slots.register({ name, id: 'dsh-subagent-bridge', order: 35, label }, () =>
                h(Tasks, { sessionLink }),
              ),
            )
          }
          void probe(0)
          return () => {
            controller.abort()
            clearTimeout(retry)
            detach?.()
            detachHome?.()
          }
        }, 'subagent-bridge: conversation tasks tab')
      },
    }
  },
})
