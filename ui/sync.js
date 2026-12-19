// Native EventSource is not portable to the desktop's custom protocol. Parse
// our numeric SSE frames on the same authenticated fetch channel as the page.
async function listen(controller, changed, path) {
  const timeout = setTimeout(() => controller.abort(), 3000)
  const { signal } = controller
  try {
    const response = await fetch(path + '?asset=events', { signal })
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

export function watch(refresh, path = '', status = (value) => {}) {
  let connection, probeTimer, retryTimer, fallback, active, seen, latest
  let streamed = false, retryDelay = 0
  function changed(rev, resync = false) {
    latest = rev
    if (resync || (seen != null && rev > seen)) refresh()
  }
  function schedule() {
    clearTimeout(probeTimer)
    if (!connection || !fallback || !active) return
    const current = connection
    probeTimer = setTimeout(async () => {
      try {
        const res = await fetch(path + '?asset=rev', { signal: current.signal })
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
    clearTimeout(probeTimer)
    clearTimeout(retryTimer)
    connection?.abort()
    connection = undefined
    seen = latest = undefined
    fallback = active = false
    retryDelay = 0
  }
  async function connect() {
    const current = connection = new AbortController()
    try {
      await listen(current, rev => {
        if (current !== connection) return
        // A reloaded plugin can reuse or reset its revision. Catch up on
        // the first valid frame, even if the last snapshot was idle.
        const recovered = retryDelay > 0
        if (!streamed || recovered) status('live')
        streamed = true
        retryDelay = 0
        changed(rev, recovered)
      }, path)
    } catch {
      // Network failures and clean EOF use the same recovery path.
    }
    if (current !== connection) return
    if (streamed) {
      status('retrying')
      latest = undefined
      retryDelay = Math.min(retryDelay ? retryDelay * 2 : 1000, 30000)
      retryTimer = setTimeout(connect, retryDelay)
      return
    }
    // Only hosts that never delivered a frame need active-only probing.
    connection = new AbortController()
    status('probing')
    fallback = true
    schedule()
  }
  function start() {
    stop()
    void connect()
  }
  function acknowledge(result) {
    seen = result.rev
    active = result.active
    if (latest > seen) refresh()
    schedule()
  }
  return { start, stop, acknowledge }
}
