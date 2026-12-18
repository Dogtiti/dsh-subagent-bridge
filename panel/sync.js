// Native EventSource is not portable to the desktop's custom protocol. Parse
// our numeric SSE frames on the same authenticated fetch channel as the page.
async function listen(controller, changed) {
  const timeout = setTimeout(() => controller.abort(), 3000)
  const { signal } = controller
  try {
    const response = await fetch('?asset=events', { signal })
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) return
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done || signal.aborted) return
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split('\n\n')
      buffer = frames.pop()
      if (buffer.length > 64) return
      for (const frame of frames) {
        if (!/^data: \d+$/.test(frame)) return
        clearTimeout(timeout)
        changed(Number(frame.slice(6)))
      }
    }
  } finally {
    clearTimeout(timeout)
    controller.abort()
  }
}

export function watch(refresh) {
  let connection, timer, fallback, active, seen, latest
  function changed(rev) {
    latest = rev
    if (seen != null && rev > seen) refresh()
  }
  function schedule() {
    clearTimeout(timer)
    if (!connection || !fallback || !active) return
    const current = connection
    timer = setTimeout(async () => {
      try {
        const res = await fetch('?asset=rev', { signal: current.signal })
        if (!res.ok) return
        const data = await res.json()
        if (current !== connection) return
        active = data.active
        changed(data.rev)
      } catch {
        // An active task can retry on the next probe.
      } finally {
        if (current === connection) schedule()
      }
    }, 1750)
  }
  function stop() {
    clearTimeout(timer)
    connection?.abort()
    connection = undefined
    seen = latest = undefined
    fallback = false
  }
  function start() {
    stop()
    const current = connection = new AbortController()
    listen(current, changed).catch(() => {}).finally(() => {
      if (current !== connection) return
      // A buffered/unsupported host must not poll while idle.
      connection = new AbortController()
      fallback = true
      schedule()
    })
  }
  function acknowledge(result) {
    seen = result.rev
    active = result.active
    if (latest > seen) refresh()
    schedule()
  }
  return { start, stop, acknowledge }
}
