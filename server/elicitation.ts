import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { MAX_BLOCKING_SECONDS } from './constants.js'

type Client = { extended: boolean; lifetime: AbortController }
type Origin = { client: Client; thread: string; reopenKey: string }
type Fields = Record<string, unknown>
export type Form = { message: string; properties: Fields; groups: string[][] }
export type Elicit = (form: Form, signal: AbortSignal) => Promise<Fields | undefined>

// Keep the binding after DELETE. A disconnected dispatcher must never look
// like a legacy caller that did not negotiate forms.
const current = new AsyncLocalStorage<Pick<Origin, 'client' | 'thread'>>()
const owners = new WeakMap<object, Origin>()
export function bindOrigin(target: object, parent?: object) {
  if (parent) {
    const origin = owners.get(parent)
    if (origin) owners.set(target, origin)
  } else {
    const who = current.getStore()
    if (who) owners.set(target, { ...who, reopenKey: randomUUID() })
  }
}
export function owner(target: object) {
  return owners.get(target)
}
export function sameCaller(target: object) {
  const who = current.getStore()
  const origin = owner(target)
  return !!who && !who.client.lifetime.signal.aborted && who.client === origin?.client && who.thread === origin.thread
}

// Only the original dispatch receipt carries this capability. A replacement
// connection must present it AND match the thread. It can present an ordinary
// form, never rebind the run, call dsh_answer or act on a plan or permission.
export function dispatchReceipt(target: object) {
  return sameCaller(target) ? { reopenKey: owner(target)!.reopenKey } : {}
}
export function canReopen(target: object, key: string) {
  const who = current.getStore()
  const origin = owner(target)
  return !!who && !who.client.lifetime.signal.aborted && who.thread === origin?.thread && key === origin.reopenKey
}

type Envelope = {
  id?: string | number
  method?: string
  params?: {
    protocolVersion?: string
    requestId?: string | number
    capabilities?: { elicitation?: { form?: object }; extensions?: Record<string, { form?: object }> }
    _meta?: { threadId?: string }
  }
  result?: { action?: string; content?: Fields }
  error?: unknown
}

// Each server request lives on its initiating POST's SSE stream. Only a
// response POST on that session can settle it, never a model tool argument.
export function formTransport() {
  const clients = new Map<string, Client>()
  const pending = new Map<string, { client: Client; call: Envelope['id']; finish: (answer?: Fields) => void }>()
  function drop(id: string) {
    clients.get(id)?.lifetime.abort()
    clients.delete(id)
  }
  function close() {
    for (const id of clients.keys()) drop(id)
  }
  function route(req: IncomingMessage, res: ServerResponse, message: Envelope, signal: AbortSignal,
    handle: (ask?: Elicit) => Promise<void>) {
    const key = String(req.headers['mcp-session-id'] ?? '')
    const client = clients.get(key)
    if (key && !client && message?.method !== 'initialize') return res.writeHead(404).end()
    const params = message?.params
    const caps = params?.capabilities
    if (message?.method === 'initialize' && message.id != null && caps?.elicitation?.form &&
        params?.protocolVersion !== '2024-11-05' && clients.size < 256) {
      const id = randomUUID()
      clients.set(id, { extended: !!caps.extensions?.['openai/elicitation']?.form, lifetime: new AbortController() })
      res.setHeader('Mcp-Session-Id', id)
    }
    if (!message?.method && typeof message?.id === 'string' && ('result' in message || 'error' in message)) {
      const slot = pending.get(message.id)
      if (!slot || slot.client !== client) return res.writeHead(404).end()
      const reply = message.result
      const data = !message.error && reply?.action === 'accept' ? reply.content : undefined
      slot.finish(data && typeof data === 'object' && !Array.isArray(data) ? data : undefined)
      return res.writeHead(202).end()
    }
    if (client && message?.method === 'notifications/cancelled') {
      for (const slot of pending.values())
        if (slot.client === client && slot.call === params?.requestId) slot.finish()
    }
    const thread = params?._meta?.threadId
    if (!client || message?.method !== 'tools/call' || typeof thread !== 'string' ||
        !thread.trim() || thread.length > 256 || !req.headers.accept?.includes('text/event-stream')) return handle()
    const ask: Elicit = ({ message: prompt, properties, groups }, withdrawn) => {
      const lifetime = AbortSignal.any([signal, withdrawn, client.lifetime.signal, AbortSignal.timeout(MAX_BLOCKING_SECONDS * 1000)])
      if (lifetime.aborted || pending.size >= 128) return Promise.resolve(undefined)
      const id = randomUUID()
      const send = (packet: object) => res.write('event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n\n')
      const requestedSchema = { type: 'object', properties, required: [],
        ...(client.extended && { 'x-openai-groups': groups.map(properties => ({ properties })) }) }
      return new Promise(resolve => {
        const finish = (answer?: Fields) => {
          if (!pending.delete(id)) return
          lifetime.removeEventListener('abort', cancel)
          resolve(answer)
        }
        const cancel = () => {
          finish()
          if (!res.destroyed && !res.writableEnded)
            send({ method: 'notifications/cancelled', params: { requestId: id } })
        }
        pending.set(id, { client, call: message.id, finish })
        lifetime.addEventListener('abort', cancel, { once: true })
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
        send({ id, method: client.extended ? 'openai/elicitation/create' : 'elicitation/create',
          params: { mode: 'form', message: prompt, requestedSchema } })
      })
    }
    return current.run({ client, thread }, () => handle(ask))
  }
  return { route, close, drop }
}
