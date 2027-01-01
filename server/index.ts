import type { Host } from './host.js'
/** Loopback MCP and the optional local panel for Bridge-managed DSH workers. */
import { claimFiles } from './instance.js'
import { registerDashboard } from './dashboard.js'
import { onSessionEvent } from './tracking.js'
import { createBridge } from './api.js'
import { createBridgeServer, loadOrCreateToken, writeEndpointFile } from './http.js'
import { loadWorkers } from './registry.js'
import { resolveSettings } from './settings.js'
import { endDecisions } from './decisions.js'

export const name = 'subagent-bridge'

export function apply(ctx: Host, config: Record<string, unknown> = {}) {
  const settings = resolveSettings(config)
  if (settings.enabled !== true) return

  const { state, api } = createBridge(ctx, {}, settings)
  ctx.effect(() => {
    let bridge: ReturnType<typeof createBridgeServer> | undefined
    let release: Awaited<ReturnType<typeof claimFiles>> | undefined
    let online = false
    const cleanup = async () => {
      online = false
      await bridge?.close()
      await state.saving
      await release?.()
    }
    let ready: Promise<void>
    ready = (async () => {
      release = await claimFiles(settings)
      if (state.disposed) return
      const token = await loadOrCreateToken(settings.endpointFile)
      if (state.disposed) return
      bridge = createBridgeServer({ api, token, port: settings.port, isReady: () => online && !state.disposed })
      await bridge.listen()
      if (state.disposed) return
      await loadWorkers(settings, state)
      if (state.registryError) throw new Error(state.registryError)
      if (state.disposed) return
      await writeEndpointFile(settings.endpointFile, {
        url: bridge.url, port: bridge.port, token, pid: process.pid, startedAt: new Date().toISOString(),
      })
      if (state.disposed) return
      ctx.on('session/event', (session, event) => onSessionEvent(ctx, state, settings, session, event))
      if (settings.dashboard) registerDashboard(ctx, api, ready!, state, settings)
      online = true
      ctx.logger?.info?.(`subagent-bridge: MCP endpoint on http://127.0.0.1:${bridge.port}/mcp`)
    })().catch(async error => {
      state.disposed = true
      await cleanup()
      ctx.logger?.warn?.(`subagent-bridge: could not start on port ${settings.port}: ${error.message}`)
    })
    return async () => {
      state.disposed = true
      state.panelEvents?.close()
      for (const off of state.scopedTools?.values() ?? []) off()
      state.scopedTools?.clear()
      for (const waiter of state.openQuestions.values()) waiter.fail(new Error('Bridge stopped'))
      for (const op of state.operations.values()) endDecisions(op)
      for (const off of state.questionAnswerers.values()) off()
      await ready
      await cleanup()
    }
  }, 'subagent-bridge: mcp endpoint')
}

export { createApi } from './api.js'
export { createBridgeServer, handleJsonRpc } from './http.js'
export { pendingQuestion } from './questions.js'
export { operationReport, sumUsage } from './operations.js'
export { saveWorkers, loadWorkers } from './registry.js'
