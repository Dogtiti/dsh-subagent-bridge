window.__ModuleLoader__.load({
  id: 'dsh-subagent-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const chinese = () => /^zh(?:-|$)/i.test(document.documentElement.lang || navigator.language)
    const label = () => (chinese() ? '任务看板' : 'Task board')
    const panelId = 'dsh-subagent-bridge'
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
              : 'Could not load the task board. Check that the bridge is enabled.',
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
        style: {
          border: 0,
          width: '100%',
          flex: '1 1 0',
          minHeight: 0,
          marginTop: 'var(--dsh-frame-top-clearance, 0px)',
          isolation: 'isolate',
        },
        onLoad: (event) => {
          // An HTTP error page also fires load. Only the panel boot script reveals the body.
          const doc = event.currentTarget.contentDocument
          if (!doc?.querySelector('#runs') || doc.body.hidden) setFailed(true)
        },
      })
    }

    function BoardIcon({ size }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          'aria-hidden': true,
        },
        h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 3 }),
        h('path', { d: 'M7.5 7.5v6M12 7.5v9M16.5 7.5v3' }),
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
            if (signal.aborted || typeof id !== 'string') return false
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
          let retry, detachMain, detachSidebar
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
            // The board belongs to the host, even when no conversation is open.
            detachMain = ctx.slots.inject('main', () =>
              ctx.slots.register({ name: 'main', key: panelId }, () => h(Tasks, { sessionLink })),
            )
            detachSidebar = ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register({ name: 'sidebar.panellist', id: panelId, order: 30, label }, BoardIcon),
            )
          }
          void probe(0)
          return () => {
            controller.abort()
            clearTimeout(retry)
            detachSidebar?.()
            detachMain?.()
          }
        }, 'subagent-bridge: global task board')
      },
    }
  },
})
