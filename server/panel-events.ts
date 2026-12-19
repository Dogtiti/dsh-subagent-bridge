import type { State } from './types.js'
// A version belongs to this plugin instance. The optional activity bit drives
// the sidebar without exposing any task, session or project data.
export function panelEvents() {
  let rev = Date.now(), timer: NodeJS.Timeout | undefined, closed = false
  const subscribers = new Set<{ send(): void; close(): void }>()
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
    stream(signal: AbortSignal, flowActive?: () => boolean) {
      let cleanup: () => void, last: number | undefined, send: (() => void) | undefined
      return new ReadableStream<Uint8Array>({
        start(controller) {
          const subscriber = {
            send() {
              if (last === rev || (controller.desiredSize ?? 0) <= 0) return
              try {
                const flag = flowActive ? (flowActive() ? ' 1' : ' 0') : ''
                // Fulfilling a pending read can synchronously trigger pull().
                last = rev
                controller.enqueue(new TextEncoder().encode('data: ' + rev + flag + '\n\n'))
              } catch {
                // The transport may already have closed during a batch.
                cleanup()
              }
            },
            close() {
              cleanup()
              try {
                controller.close()
              } catch {
                // Cancellation can win the race with abort or plugin disposal.
              }
            },
          }
          cleanup = () => {
            send = undefined
            if (!subscribers.delete(subscriber)) return
            signal.removeEventListener('abort', subscriber.close)
          }
          if (closed || signal.aborted) return subscriber.close()
          signal.addEventListener('abort', subscriber.close, { once: true })
          subscribers.add(subscriber)
          send = subscriber.send
          send()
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

export function hasActiveFlow(state: State) {
  for (const flow of state.workflows?.values() ?? [])
    if (['running', 'cancelling'].includes(flow.status)) return true
  return false
}

export function hasActiveWork(state: State) {
  if (hasActiveFlow(state)) return true
  for (const op of state.operations?.values() ?? [])
    if (!op.endedAt && !op.handedOff) return true
  return false
}
