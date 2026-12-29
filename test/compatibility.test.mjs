import test from 'node:test'
import assert from 'node:assert/strict'
import { handleJsonRpc } from '../lib/server/index.js'
import { applyModelSpec } from '../lib/server/sessions.js'
import { PACKAGE_VERSION } from '../lib/server/constants.js'

// Required fields carry a bang. Keep the baseline independent of TOOLS.
const contract = {
  dsh_task:
    'agentPreset budget cwd isolation mode model prompt! reasoningEffort request_id retry sessionId team timeoutSeconds type workspace',
  dsh_spawn:
    'agentPreset budget cwd fork_turns from isolation message! mode model reasoningEffort request_id retry task_name! team type workspace',
  dsh_followup: 'budget message! mode model reasoningEffort type worker!',
  dsh_close: 'worker!',
  dsh_answer: 'answers! instance operationId worker! workflowId',
  dsh_list_workers: 'includeResults include_text limit offset root status',
  dsh_dispatch: 'mode sessionId! text!',
  dsh_wait: 'targets! timeoutMs',
  dsh_read_result: 'sessionId! sinceSeq! waitSeconds',
  dsh_list_sessions: '',
  dsh_status: 'operationId worker',
  dsh_result: 'operationId worker',
  dsh_logs: 'limit operationId worker',
  dsh_cancel: 'operationId timeoutMs worker',
  dsh_abort: 'request_id worker',
  dsh_usage: 'day model root type',
  dsh_worktree: 'action confirm files operationId worker',
  dsh_batch: 'autoClose budget concurrency cwd goal isolation manualGrant request_id retries tasks! timeoutMs waitFor workspace',
  dsh_policy: 'cwd hook',
  dsh_orchestrate:
    'autoClose budget compactTools concurrency cwd! goal! independentReview isolation manualGrant maxRevisions planner request_id retries reviewChecks reviewFacts tasks timeoutMs waitFor workspace',
  dsh_workflow: 'action additionalChecks attention compact confirm createdAfter cwd evidence feedback manualGrant operationId request_id since task timeoutMs waitFor workflowId',
}
const rpc = (method, params) => handleJsonRpc({ jsonrpc: '2.0', id: 1, method, params }, {})
test('the public bridge tool inputs and supported MCP revisions remain compatible', async () => {
  for (const protocolVersion of ['2025-06-18', '2025-03-26', '2024-11-05']) {
    const { result } = await rpc('initialize', { protocolVersion })
    assert.equal(result.protocolVersion, protocolVersion)
    assert.equal(result.serverInfo.version, PACKAGE_VERSION)
    assert.equal(result.serverInfo.name, 'dsh-subagent-bridge')
  }
  const {
    result: { tools },
  } = await rpc('tools/list')
  assert.equal(tools.length, Object.keys(contract).length)
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length)
  for (const { name, inputSchema: schema } of tools) {
    assert.equal(schema.type, 'object')
    assert.equal(schema.additionalProperties, false)
    assert.equal(
      Object.keys(schema.properties)
        .sort()
        .map((k) => k + (schema.required?.includes(k) ? '!' : ''))
        .join(' '),
      contract[name],
      name,
    )
  }
  const props = (name) => tools.find((t) => t.name === name).inputSchema.properties
  assert.deepEqual(props('dsh_orchestrate').reviewChecks.items.required, ['command'])
  assert.equal(props('dsh_orchestrate').reviewChecks.items.additionalProperties, false)
  const plan = props('dsh_orchestrate')
  assert.deepEqual(plan.reviewFacts.items.required, ['path', 'question', 'expected'])
  assert.equal(plan.reviewFacts.items.properties.task.type, 'string')
  assert.equal(plan.reviewFacts.items.properties.expected.type, 'boolean')
  assert.deepEqual(plan.tasks.items.properties.requiredChecks.items, plan.reviewChecks.items)
  assert.deepEqual(props('dsh_workflow').additionalChecks.items, plan.reviewChecks.items)
  assert.equal(props('dsh_batch').tasks.items.properties.requiredChecks, undefined)
  assert.deepEqual(props('dsh_batch').waitFor.enum, ['all', 'any', 'first_success'])
  assert.deepEqual(props('dsh_workflow').action.enum, ['status', 'accept', 'revise', 'resume', 'cancel', 'rerun', 'reparse', 'evidence', 'retry_review'])
  assert.equal(props('dsh_workflow').operationId.type, 'string')
  assert.equal(props('dsh_workflow').confirm.type, 'boolean')
  assert.deepEqual(props('dsh_batch').tasks.items.required, ['name', 'message'])
  assert.equal((await rpc('prompts/list')).result.prompts[0].name, 'orchestrate')
})
test('model selection is scoped to an agent on both host families and never updates defaults', async () => {
  for (const legacy of [true, false]) {
    const calls = []
    const target = legacy ? {} : { model: { select: (s) => calls.push(s) } }
    const service = {
      agents: {
        serializeImageAdmission: (agent, fn) => fn(),
        selectForNextRequest: (a, s) => {
          assert.equal(a, target)
          calls.push(s)
        },
      },
      selectModel: () => assert.fail('controller changes the global default'),
      resolveAgent: async () => ({ agent: target }),
    }
    const ctx = {
      get: (n) =>
        ({
          sessionController: service,
          agentDefaultModel: { saveSelection: () => assert.fail('global write') },
          llm: { isModelInCatalog: async (_, m) => m !== 'bad', resolveCallConfig: (s) => s },
        })[n],
    }
    await assert.rejects(applyModelSpec(ctx, 's', 'p/bad'), /unavailable/)
    const selected = await applyModelSpec(ctx, 's', 'p/good', 'high')
    assert.deepEqual(calls, [{ provider: 'p', model: 'good', reasoningEffort: 'high' }])
    assert.deepEqual(selected, calls[0])
    delete service.agents
    delete target.model
    await assert.rejects(applyModelSpec(ctx, 's', 'p/good'), /session-local/)
  }
})
