// A version belongs to this plugin instance. Subscribers receive invalidations
// only. The authenticated panel actions remain the sole source of task data.
export function panelEvents() {
  let rev = Date.now(), timer, closed = false
  const subscribers = new Set()
  return {
    get rev() { return rev },
    touch() {
      rev++
      if (!subscribers.size || timer) return
      // Batch bursts of tokens/tool events without postponing the trailing update.
      timer = setTimeout(() => {
        timer = undefined
        for (const subscriber of subscribers) subscriber.send()
      }, 180)
    },
    stream(signal) {
      let cleanup, last, send
      return new ReadableStream({
        start(controller) {
          const subscriber = {
            send() {
              if (last === rev || controller.desiredSize <= 0) return
              controller.enqueue(new TextEncoder().encode('data: ' + rev + '\n\n'))
              last = rev
            },
            close() {
              cleanup()
              controller.close()
            },
          }
          cleanup = () => {
            subscribers.delete(subscriber)
            signal.removeEventListener('abort', subscriber.close)
          }
          if (closed || signal.aborted) return subscriber.close()
          signal.addEventListener('abort', subscriber.close, { once: true })
          subscribers.add(subscriber)
          subscriber.send()
          send = subscriber.send
        },
        pull() { send?.() },
        cancel() { cleanup() },
      })
    },
    close() {
      closed = true
      clearTimeout(timer)
      for (const subscriber of subscribers) subscriber.close()
    },
  }
}

export function hasActiveWork(state) {
  for (const flow of state.workflows?.values() ?? [])
    if (['running', 'cancelling'].includes(flow.status)) return true
  for (const op of state.operations?.values() ?? [])
    if (!op.endedAt && !op.handedOff) return true
  return false
}
