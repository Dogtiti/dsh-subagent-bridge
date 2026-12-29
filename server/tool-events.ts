import type { HostEvent } from './host.js'

// Normalize only host-recorded calls inside this operation's event window.
// Never interpret run_code source or its outer result as evidence of a subcall.
export function toolWindow() {
  const roots = new Map<string, Map<string, HostEvent['data'] | undefined>>()
  return ({ type, seq, data }: HostEvent): HostEvent | undefined => {
    if (!data) return
    if (type === 'tool/call' && data.callId) {
      if (data.name === 'run_code') roots.set(data.callId, new Map())
      return { type, seq, data: { ...data, callId: 'native:' + data.callId } }
    }
    if (type === 'tool/result') {
      const id = data.message?.toolCallId ?? data.callId
      if (!id) return
      roots.delete(id)
      return { type, seq, data: { ...data, message: { ...data.message, toolCallId: 'native:' + id } } }
    }
    if (type !== 'tool/ptc-dispatch-start' && type !== 'tool/ptc-dispatch') return
    const { rootCallId, parentCallId, subCallId, name } = data
    const calls = rootCallId && roots.get(rootCallId)
    if (!calls || !parentCallId || !subCallId || !name) return
    const callId = JSON.stringify([rootCallId, parentCallId, subCallId])
    if (type === 'tool/ptc-dispatch-start') {
      if (calls.has(subCallId)) return
      calls.set(subCallId, data)
      return { type: 'tool/call', seq, data: { callId, rootCallId, subCallId, name, arguments: data.arguments } }
    }
    const start = calls.get(subCallId)
    if (start?.name !== name || start.parentCallId !== parentCallId || typeof data.isError !== 'boolean') return
    if (name === 'bash') {
      const a = start.arguments, b = data.arguments
      if (!a || !b || typeof a === 'string' || typeof b === 'string' ||
          a.command !== b.command || !!a.run_in_background !== !!b.run_in_background) return
    }
    calls.set(subCallId, undefined)
    const message = { toolCallId: callId, isError: data.isError, content: data.content }
    return { type: 'tool/result', seq, data: { message, error: data.error, meta: data.meta } }
  }
}
