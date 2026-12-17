window.__ModuleLoader__.load({
  id: 'dsh-subagent-bridge',
  factory(require) {
    const React = require('react')
    const language = () => /^zh(?:-|$)/i.test(document.documentElement.lang || navigator.language) ? 'zh' : 'en'
    function Entry() {
      const [visible, show] = React.useState(false)
      const [lang, setLang] = React.useState(language)
      React.useEffect(() => {
        // DSH mirrors its active locale on <html>, including changes made after mount.
        const observer = new MutationObserver(() => setLang(language()))
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
        setLang(language())
        return () => observer.disconnect()
      }, [])
      React.useEffect(() => {
        const controller = new AbortController()
        // The route appears only after this instance wins startup ownership.
        let retry
        const probe = async attempt => {
          try {
            const response = await fetch('api/subagent-bridge?asset=probe', { signal: controller.signal })
            if (response.ok) {
              show((await response.json()).enabled === true)
              return
            }
            if (![404, 503].includes(response.status)) return
          } catch { /* The host may still be starting. */ }
          if (!controller.signal.aborted && attempt < 3)
            retry = setTimeout(() => probe(attempt + 1), 300 * 2 ** attempt)
        }
        void probe(0)
        return () => {
          controller.abort()
          clearTimeout(retry)
        }
      }, [])
      if (!visible) return null
      const label = lang === 'zh' ? '任务' : 'Tasks'
      return React.createElement(
        'a',
        {
          href: 'api/subagent-bridge?lang=' + lang,
          target: '_blank',
          rel: 'noopener noreferrer',
          title: 'DSH Bridge · ' + label,
          style: {
            color: 'inherit',
            fontSize: '13px',
            padding: '4px 6px',
            whiteSpace: 'nowrap',
            textDecoration: 'none',
          },
        },
        label,
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        const name = 'conversation.input.right'
        ctx.slots.inject(name, () =>
          ctx.slots.register({ name, id: 'dsh-subagent-bridge' }, () => React.createElement(Entry)),
        )
      },
    }
  },
})
