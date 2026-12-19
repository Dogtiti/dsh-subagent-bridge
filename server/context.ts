import type { State, Operation } from './types.js'
import type { Host } from './host.js'
// DSH sends tool schemas to the model at every step. Scope the reduction to the
// bridge's own development turn, never a preset, shared session or global root.
const local = new Set([
  'read', 'glob', 'grep', 'read_image', 'bash', 'pwsh', 'ask_user_question',
  'job_output', 'job_list', 'job_kill', 'skill', 'todo_write', 'todowrite',
])
const edits = new Set(['apply_patch', 'edit', 'write', 'str_replace_editor'])

export function scopeTools(ctx: Host, state: State, op: Operation) {
  const flow = op.workflowId == null ? undefined : state.workflows.get(op.workflowId)
  if (state.disposed || !flow?.compactTools || op.busyAtDispatch || !['coding', 'review'].includes(op.type)) return
  try {
    const agent = ctx.get('agents')?.get?.(op.sessionId)
    if (!agent?.ctx || Object.is(agent.ctx, ctx)) return
    const tools = agent.ctx.get?.('tools') ?? agent.ctx.tools
    if (typeof tools?.restrict !== 'function' || typeof tools.getAll !== 'function') return
    const names = tools.getAll(agent).map(t => t.name)
    // A custom registry may not use the built-in names. Keep it intact.
    if (!names.includes('read') || !names.some(n => n === 'bash' || n === 'pwsh')) return
    const allow = names.filter(n => local.has(n) || (op.type === 'coding' && edits.has(n)))
    if (names.length === allow.length) return
    const off = tools.restrict({ allow })
    state.scopedTools ??= new Map()
    state.scopedTools.set(op.operationId, () => {
      try { off() } catch { /* Scope already disposed by the Host. */ }
    })
    op.toolScope = { available: names.length, selected: allow.length }
  } catch {
    // Old hosts and some agent presets do not expose scoped tool filtering.
    op.toolScope = { unsupported: true }
  }
}

export function releaseTools(state: State, op: Operation) {
  state.scopedTools?.get(op.operationId)?.()
  state.scopedTools?.delete(op.operationId)
}
