import type { State, Operation, ToolScope } from './types.js'
import type { Host } from './host.js'
// DSH sends tool schemas to the model at every step. Scope the reduction to the
// bridge's own development turn, never a preset, shared session or global root.
const local = new Set([
  'read', 'glob', 'grep', 'read_image', 'bash', 'pwsh', 'ask_user_question',
])
const support = new Set([
  'job_output', 'job_list', 'job_kill', 'skill', 'todo_write', 'todowrite',
])
const edits = new Set(['apply_patch', 'edit', 'write', 'str_replace_editor'])

export function scopeWarning(scope?: ToolScope) {
  return scope && 'unsupported' in scope ? scope.reason ?? 'scopeMissing' : undefined
}

export function scopeTools(ctx: Host, state: State, op: Operation) {
  const flow = op.workflowId == null ? undefined : state.workflows.get(op.workflowId)
  if (state.disposed || op.busyAtDispatch || op.queued) {
    op.toolScope = { unsupported: true, reason: state.disposed ? 'scopeMissing' : 'scopeBusy' }
    return
  }
  try {
    const agent = ctx.get('agents')?.get?.(op.sessionId)
    if (Object.is(agent?.ctx, ctx)) {
      op.toolScope = { unsupported: true, reason: 'scopeShared' }
      return
    }
    const tools = agent?.ctx?.get?.('tools') ?? agent?.ctx?.tools
    if (!agent || typeof tools?.restrict !== 'function' || typeof tools.getAll !== 'function') {
      op.toolScope = { unsupported: true, reason: 'scopeMissing' }
      return
    }
    const names = tools.getAll(agent).map(t => t.name)
    // Prevent a direct bounce back to Codex independently of tool compaction.
    // DSH's reserved run_code entry may not be named in an allow filter.
    const deny = names.filter(name => name === 'subagent_codex')
    const role = flow?.control?.worker && flow.control.worker === op.taskName ? 'planning' : op.type
    const writable = ['coding', 'ui', 'documentation', 'complex', 'testing'].includes(role)
    const compact = flow?.compactTools && (writable || ['review', 'planning', 'research', 'summary'].includes(role)) &&
      names.includes('read') && names.some(n => n === 'bash' || n === 'pwsh')
    const repair = flow?.control?.worker === op.taskName && flow?.control?.repairFor && !flow.control.recheck
    const allow = repair ? [] : compact ? names.filter(n => local.has(n) || (writable && (edits.has(n) || support.has(n))) ||
      (role === 'research' && ['web_search', 'web_fetch'].includes(n))) : undefined
    if (!deny.length && (!allow || names.length === allow.length)) return
    const off = tools.restrict(allow ? { allow } : { deny })
    state.scopedTools ??= new Map()
    state.scopedTools.set(op.operationId, () => {
      try { off() } catch { /* Scope already disposed by the Host. */ }
    })
    op.toolScope = { available: names.length, selected: allow?.length ?? names.length - deny.length }
  } catch {
    // Old hosts and some agent presets do not expose scoped tool filtering.
    op.toolScope = { unsupported: true, reason: 'scopeFailed' }
  }
}

export function releaseTools(state: State, op: Operation) {
  state.scopedTools?.get(op.operationId)?.()
  state.scopedTools?.delete(op.operationId)
}
