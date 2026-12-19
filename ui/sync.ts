// Native EventSource is not portable to the desktop's custom protocol. Parse
// revisions and the optional sidebar activity bit on the owner's fetch channel.
async function listen(controller: AbortController, changed: (rev: number, flowActive?: boolean) => void, path: string) {
  const timeout = setTimeout(() => controller.abort(), 3000)
  const { signal } = controller
  try {
    const response = await fetch(path + '?asset=events', { signal, headers: { 'x-bridge-panel': '1' } })
    if (!response.body || !response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) return
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done || signal.aborted) return
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split('\n\n')
      buffer = frames.pop()!
      if (buffer.length > 64) return
      for (const frame of frames) {
        const match = /^data: (\d+)(?: ([01]))?$/.exec(frame)
        if (!match) return
        clearTimeout(timeout)
        changed(Number(match[1]), match[2] == null ? undefined : match[2] === '1')
      }
    }
  } finally {
    clearTimeout(timeout)
    controller.abort()
  }
}

export function watch(
  refresh: () => void,
  path = '',
  status: (value: 'live' | 'retrying' | 'probing') => void = () => {},
  sidebar?: (active: boolean) => boolean,
) {
  let connection: AbortController | undefined
  let probeTimer: number | undefined, retryTimer: number | undefined
  let fallback = false, active = false
  let seen: number | undefined, latest: number | undefined
  let streamed = false, retryDelay = 0
  function changed(rev: number, flowActive?: boolean, resync = false) {
    latest = rev
    // With no mounted page, this frame is already the complete snapshot.
    if (flowActive != null && sidebar?.(flowActive)) {
      seen = rev
      return
    }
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
        changed(data.rev, data.flowActive)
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
      await listen(current, (rev, flowActive) => {
        if (current !== connection) return
        // A reloaded plugin can reuse or reset its revision. Catch up on
        // the first valid frame, even if the last snapshot was idle.
        const recovered = retryDelay > 0
        if (!streamed || recovered) status('live')
        streamed = true
        retryDelay = 0
        changed(rev, flowActive, recovered)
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
  function acknowledge(result: { rev: number; active: boolean }) {
    seen = result.rev
    active = result.active
    if (latest != null && latest > seen) refresh()
    schedule()
  }
  return { start, stop, acknowledge }
}
