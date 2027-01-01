// Real DSH sessions, event validation and model selection. Only provider
// responses and the desktop command transport are simulated.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const rootPath = resolve(process.env.BRIDGE_PACKAGE ?? '.')
const manifest = JSON.parse(await readFile(join(rootPath, 'package.json'), 'utf8'))
const modules = manifest.files.find(pattern => pattern.endsWith('/**/*.js')).split('/')[0]
const plugin = file => import(pathToFileURL(join(rootPath, modules, 'server', file)))
const { createApi, createBridgeServer, handleJsonRpc } = await import(pathToFileURL(join(rootPath, manifest.exports['.'])))
const { resolveSettings } = await plugin('settings.js')
const { codexHooks } = await plugin('codex-hooks.js')
const { onSessionEvent } = await plugin('tracking.js')

const version = process.env.DSH_VERSION
const legacy = version.startsWith('0.2.')
const v04 = version.startsWith('0.4.')
const ptc = version.startsWith('0.4.1-alpha.')
const load = (name) =>
  import('../node_modules/dsh-' + version + '/node_modules/@deepseek-ai/dsh-' + name + '/lib/index.js')
const session = await load('session')
const agent = await load('agent')
// 0.2.2 has AgentModel but still uses the original Session constructor.
const legacySelection = typeof agent.AgentModel !== 'function'
const store = legacy ? session : await load('session-store')
const data = legacy ? null : await load('session-data')

function createSession(id) {
  if (legacy) return new session.Session(id)
  const log = session.checkSessionLog(id, session.buildSessionHeader(id), undefined, undefined, 'snapshot')
  return store.Session.fromData(new data.ArraySessionData(log, {}), { mode: 'create' })
}

function liveAgent(s) {
  const events = new Map()
  const instance = { session: s, status: 'idle', current: undefined }
  if (legacySelection) {
    const selection = {}
    agent.installModelSelection(
      {
        on: (event, fn) => {
          events.set(event, fn)
          return () => events.delete(event)
        },
      },
      selection,
    )
    instance.select = (choice) => {
      s.append('model/selection', choice)
      selection.current = choice
    }
    instance.current = async () => {
      await events.get('system-prompt/assemble')({}, {}, async () => ({ variables: {} }))
      return events.get('agent/request')({}, async () => ({}))
    }
  } else {
    instance.model = new agent.AgentModel(
      () => ({
        lastUsed: null,
        pending: s.snapshotEvents().findLast((e) => e.type === 'model/selection')?.data ?? null,
      }),
      s,
      {},
    )
    instance.current = () => instance.model.current()
  }
  return instance
}
test('DSH ' + version + ' session + Hook + loopback MCP + multi-model review', async (t) => {
  const home = await mkdtemp(join(process.cwd(), '.bridge-compat-'))
  const settings = resolveSettings({
    workersFile: join(home, 'workers.json'),
    endpointFile: join(home, 'endpoint.json'),
    orchestrator: { executor: ['test/primary', 'test/reserve'] },
    routes: { review: 'test/reviewer' },
  })
  const sessions = new Map(),
    agents = new Map(),
    state = {},
    used = []
  let defaultWrites = 0,
    review = 0
  const beforeDelivery = []
  const sessionController = {
    agents: legacySelection ? { selectForNextRequest: (target, choice) => target.select(choice) } : {},
    selectModel: () => {
      defaultWrites++
      throw new Error('global model write')
    },
    async create() {
      const s = createSession('session-' + sessions.size)
      sessions.set(s.id, s)
      agents.set(s.id, liveAgent(s))
      return { sessionId: s.id }
    },
    async prompt(req) {
      const s = sessions.get(req.sessionId)
      const current = await agents.get(req.sessionId).current()
      used.push(current.model)
      const send = (type, data, ...args) => onSessionEvent(ctx, state, settings, s, s.append(type, data, ...args))
      const turn = 1 + s.snapshotEvents().filter((e) => e.type === 'turn/start').length
      send('turn/start', { turn })
      const context = beforeDelivery.shift()
      if (context) {
        send('user/message', { role: 'user', source: context, content: [{ type: 'text', text: 'memory' }] }, { surfaceOp: 'append' })
      }
      send(
        'user/message',
        { role: 'user', source: { kind: 'user', rpcId: req.requestId }, content: req.content },
        { surfaceOp: 'append' },
      )
      // A context plugin can inject a user-role message between host reminders (#12).
      for (const source of [
        { kind: 'agent-instructions' },
        { kind: 'runtime-context' },
        { kind: 'skill-catalog' },
        { kind: 'engramory', speaker: { role: 'none' } },
        { kind: 'time-context' },
      ]) {
        send('user/message', { role: 'user', source, content: [{ type: 'text', text: 'context' }] }, { surfaceOp: 'append' })
      }
      if (current.model === 'primary') {
        send('turn/end', { turn, reason: { kind: 'error', error: { code: 'RATE_LIMIT', message: 'fixture' } } })
        return { accepted: true }
      }
      const callId = 'read-' + turn
      send('tool/call', { turn, step: 1, name: 'read', callId, arguments: JSON.stringify({ file_path: join(home,'src/query.ts') }) })
      send('tool/result', { turn, step: 1, message: {
        id: 'result-' + turn, role: 'tool', toolCallId: callId, source: { kind:'tool', callId },
        content: [{ type: 'text', text: 'private result' }],
      } }, { surfaceOp: 'append' })
      if (current.model === 'reviewer' || req.content[0].text.includes('node --test local.test.mjs')) {
        const checkId = 'check-' + turn
        const command = current.model === 'reviewer' ? 'node --test joint.test.mjs' : 'node --test local.test.mjs'
        assert.ok(req.content[0].text.includes(command))
        const content = [{ type: 'text', text: '# tests 1\n# pass 1\n# fail 0' }]
        if (ptc) {
          send('tool/call', { turn, step: 1, name: 'run_code', callId: checkId, arguments: '{}' })
          const sub = { rootCallId: checkId, parentCallId: checkId, subCallId: checkId + ':ptc:1',
            name: 'bash', arguments: { command } }
          send('tool/ptc-dispatch-start', sub)
          send('user/message', { role: 'user', source: { kind: 'plugin:memory', form: 'snapshot' },
            content: [{ type: 'text', text: 'private context' }] }, { surfaceOp: 'append' })
          send('tool/ptc-dispatch', { ...sub, content, isError: false })
        } else {
          send('tool/call', { turn, step: 1, name: 'bash', callId: checkId, arguments: JSON.stringify({ command }) })
        }
        send('tool/result', { turn, step: 1, message: {
          id: 'joint-' + turn, role: 'tool', toolCallId: checkId, source: { kind: 'tool', callId: checkId },
          content: ptc ? [{ type: 'text', text: 'program finished' }] : content,
        } }, { surfaceOp: 'append' })
      }
      const text =
        current.model === 'reviewer'
          ? JSON.stringify(
              ++review === 1
                ? { accept: false, task: 'verify', reason: 'missing check' }
                : { accept: true, evidence: 'reviewed again' },
            )
          : 'done'
      send(
        'assistant/message',
        {
          turn,
          step: 1,
          stream: [],
          usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
          message: { role: 'assistant', content: [{ type: 'text', text }] },
        },
        { surfaceOp: 'append' },
      )
      send('turn/end', { turn, reason: { kind: 'completed' } })
      return { accepted: true }
    },
  }
  const services = {
    sessionController,
    sessions,
    agents,
    agentDefaultModel: {
      saveSelection() {
        defaultWrites++
      },
    },
    llm: { isModelInCatalog: () => true, resolveCallConfig: (choice) => choice },
  }
  const ctx = { get: (name) => services[name] }
  const api = createApi(ctx, state, settings)
  const token = randomBytes(24).toString('base64url')
  const server = createBridgeServer({ api, token, port: 0 })
  await server.listen()
  t.after(async () => {
    state.disposed = true
    await server.close()
    await state.saving
    await rm(home, { recursive: true, force: true })
  })
  await writeFile(settings.endpointFile, JSON.stringify({ port: server.port, token }))
  await codexHooks(settings, state, home)('install')
  const command = JSON.parse(await readFile(join(home, 'hooks.json'), 'utf8')).hooks.UserPromptSubmit[0].hooks[0]
    .command
  const hook = await new Promise((resolve, reject) => {
    const child = execFile(
      '/bin/sh',
      ['-c', command],
      { env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd: home, prompt: 'Implement feature' }))
  })
  assert.match(JSON.parse(hook).hookSpecificOutput.additionalContext, /dsh_orchestrate/)
  const call = async (name, args) => {
    const reply = await fetch('http://127.0.0.1:' + server.port + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const { result } = await reply.json()
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  assert.equal((await call('dsh_policy', { cwd: home })).profile.mode, 'auto')
  const run = await call('dsh_orchestrate', {
    cwd: home,
    goal: 'verify',
    tasks: [{ name: 'verify', message: 'check', files: [], acceptance: 'pass',
      requiredChecks: [{ command: 'node --test local.test.mjs', minPassed: 1 }] }],
    independentReview: true,
    reviewChecks: [{ command: 'node --test joint.test.mjs', minPassed: 1 }],
    timeoutMs: 6000,
  })
  assert.equal(run.status, 'awaiting_review', JSON.stringify(run))
  assert.deepEqual(run.control.evidence, { required: 1, missing: [] })
  assert.equal(run.tasks[0].checks[0].taskCheck, 1)
  const id = { workflowId: run.workflowId }
  const revision = await call('dsh_workflow', {
    ...id,
    action: 'revise',
    task: 'verify',
    feedback: 'check again',
    timeoutMs: 6000,
  })
  assert.equal(revision.status, 'awaiting_review', JSON.stringify(revision))
  assert.deepEqual(revision.tasks[0].evidence.missing, [])
  assert.deepEqual(revision.control.evidence.missing, [])
  assert.equal(revision.control.checks.length, 1)
  assert.equal(revision.control.checks[0].reviewCheck, 1)
  assert.deepEqual(used, ['primary', 'reserve', 'reviewer', 'reserve', 'reviewer'])
  assert.equal(defaultWrites, 0)
  const done = await call('dsh_workflow', { ...id, action: 'accept', feedback: 'all tests verified' })
  assert.equal(done.status, 'completed')
  assert.equal(done.reviews.length, 4)
  const { collaboration } = await plugin('collaboration.js')
  const { space } = collaboration(state, run.workflowId, ctx)
  const activity = space.agents[0].activities
  assert.equal(activity.length, 2)
  assert.equal(activity[1].status, 'passed')
  assert.equal(activity[0].file, 'src/query.ts')
  assert.equal(activity[0].status, 'returned')
  assert.ok(activity[0].end > activity[0].seq)
  assert.equal(space.delivery.decision.text, 'all tests verified')
  assert.equal(space.delivery.report.text, 'reviewed again')
  assert.equal(space.events.filter(e => e.kind === 'revise').length, 1)
  assert.doesNotMatch(JSON.stringify(space), /private result|file_path/)
  assert.doesNotMatch(JSON.stringify(done), /activities|private result|file_path|"expected"/)
  assert.doesNotMatch(JSON.stringify(done.tasks), /src\/query/)
  assert.ok(!JSON.stringify(done.tasks).includes(home))
  assert.equal(
    (await call('dsh_usage', {})).groups.reduce((n, g) => n + g.totalTokens, 0),
    20,
  )

  // Check the MCP dispatch/read path on two independent workers, including
  // upgrading a runtime whose old in-memory chain would block all callers.
  state.chain = { depth: 1, active: 1, until: Date.now() + 60000 }
  const spawn = task_name => call('dsh_spawn', {
    task_name, request_id: 'request-' + task_name, message: 'start', model: 'test/reserve', fork_turns: 'none', cwd: home,
  })
  // #38: a memory plugin can insert a notice or snapshot before the first RPC delivery.
  beforeDelivery.push(
    { kind: 'plugin:meow-memory', form: 'notice', summary: 'Memory initialized' },
    { kind: 'plugin:meow-memory', form: 'snapshot', sections: [{ name: 'memory', text: 'memory' }] },
  )
  const jobs = await Promise.all(['left', 'right'].map(spawn))
  assert.equal(beforeDelivery.length, 0)
  assert.notEqual(jobs[0].sessionId, jobs[1].sessionId)
  for (const { operationId, sessionId } of jobs) {
    const result = await call('dsh_result', { operationId })
    assert.equal(result.status, 'completed')
    assert.equal(result.text, 'done')
    assert.equal(result.usage.usageSource, 'dsh')
    assert.equal(result.usage.totalTokens, 5)
    const { events } = await call('dsh_logs', { operationId })
    assert.equal(events.filter(e => e.event === 'user/message').length, 1)
    assert.ok(events.some(e => e.event === 'assistant/message'))
    assert.equal((await call('dsh_read_result', { sessionId, sinceSeq: 0, waitSeconds: 0 })).text, 'done')
  }
  const beforeReplay = used.length
  const replay = await spawn('left')
  assert.equal(replay.operationId, jobs[0].operationId)
  assert.equal(replay.replayed, true)
  assert.equal(used.length, beforeReplay)
  const replies = await Promise.all(jobs.map(async ({ sessionId }) => {
    const dispatch = await call('dsh_dispatch', { sessionId, text: 'continue' })
    assert.equal(dispatch.accepted, true)
    const read = await call('dsh_read_result', { sessionId, sinceSeq: dispatch.seqAtDispatch, waitSeconds: 0 })
    assert.equal(read.text, 'done')
    return dispatch.operationId
  }))
  assert.notEqual(replies[0], replies[1])
  assert.equal(defaultWrites, 0)
})

if (ptc || version === '0.4.0-rc.2') test('DSH ' + version + ' retains Bash status through its real spill policy', async () => {
  const { apply } = await load('spill-policy')
  const { toolWindow } = await plugin('tool-events.js')
  const { observeCheck } = await plugin('checks.js')
  const hooks = new Map()
  const storePath = '/private/full.log'
  const store = { saveText: async () => ({ locator: storePath, retrievalHint: 'Read for details.' }) }
  apply({ on: (name, hook) => hooks.set(name, hook), get: key => key === 'spillStore' && store }, { maxInlineTokens: 12500 })
  const exec = { name: 'bash', callId: 'check', agent: { session: { header: { id: 'fixture' } } } }
  for (const exit of [0, 1]) {
    const text = 'test output\n'.repeat(8000) + 'suite finished\n' + (exit ? '[exit code: 1]' : '')
    const result = { content: [{ type: 'text', text }], isError: false }
    const call = { name: 'bash', arguments: { command: 'npm test' } }
    const normalize = toolWindow()
    const checks = new Map()
    const send = (type, data) => {
      const event = normalize({ type, data })
      if (event) observeCheck(checks, event)
    }
    let content
    if (ptc) {
      const sub = { ...call, rootCallId: 'p', parentCallId: 'p', subCallId: exec.callId }
      send('tool/call', { name: 'run_code', callId: 'p' })
      send('tool/ptc-dispatch-start', sub)
      content = await hooks.get('tools/ptc-dispatch-log')({ ...sub, exec }, async () => result.content)
      send('tool/ptc-dispatch', { ...sub, content, isError: false })
    } else {
      send('tool/call', { ...call, callId: exec.callId })
      const decision = await hooks.get('tools/post-execute')(exec, result, async () => ({ kind: 'accept' }))
      content = decision.content
      send('tool/result', { message: { toolCallId: exec.callId, content } })
    }
    assert.ok(content.at(-1).text.includes(storePath))
    assert.deepEqual([...checks.values()].map(c => c.status), [exit ? 'failed' : 'passed'])
    assert.doesNotMatch(JSON.stringify([...checks.values()]), /full\.log|test output/)
  }
})

if (v04 || ['0.3.0-rc.4', '0.3.0-rc.5'].includes(version)) test('MCP alone answers the foreground ask tool while approvals stay with DSH', { timeout: 5000 }, async t => {
  const { Context } = await import('../node_modules/dsh-' + version + '/node_modules/@deepseek-ai/cordis/lib/index.js')
  const { createScope } = await load('scope')
  const { UserQuestionService } = await load('user-questions')
  const askTool = await load('tool-ask-user')
  const { dashboardRoute } = await plugin('dashboard.js')
  const root = new Context()
  const s = createSession('session-question')
  const worker = { id: s.id, session: s, status: 'running' }
  const scope = createScope(root, worker)
  t.after(() => scope.dispose())
  worker.ctx = scope.ctx
  const agents = new Map([[worker.id, worker]])
  root.provide('agents')
  root.set('agents', agents)
  const userQuestions = new UserQuestionService(root)
  let tool, desktopCalls = 0
  askTool.apply({ tools: { register: definition => { tool = definition } }, userQuestions })
  // On desktop this listener existed before the worker. It consumes a
  // foreground request without calling next(). answer() only handles continued calls.
  root.on('user-questions/request', () => {
    desktopCalls++
    return { answers: [{ id: 'mode', selected: ['B'] }] }
  })
  const services = {
    agents, userQuestions, sessions: new Map([[s.id, s]]),
    sessionController: {
      create: () => ({ sessionId: s.id }),
      prompt(req) {
        s.append('turn/start', { turn: 1 })
        s.append('user/message', { role: 'user', source: { kind: 'user', rpcId: req.requestId }, content: req.content }, { surfaceOp: 'append' })
        return { accepted: true }
      },
    },
  }
  const ctx = { get: key => services[key] }
  const settings = { ...resolveSettings({}), workersFile: '' }
  const state = {}
  const api = createApi(ctx, state, settings)
  const route = dashboardRoute(ctx, api, undefined, state, settings)
  const post = (action, args) => route.fetch(new Request('http://dsh.internal/api/subagent-bridge', {
    method: 'POST', headers: { 'x-bridge-panel': '1' }, body: JSON.stringify({ action, args }),
  }))
  const flow = { id: 'flow', goal: 'test', createdAt: Date.now(), status: 'running', tasks: [], reviews: [], revisions: 0 }
  state.workflows.set(flow.id, flow)
  state.reconcile = undefined
  const { operationId } = await api.spawn({ taskName: 'stats', message: 'choose', workflowId: flow.id })
  flow.tasks.push({ worker: 'stats', name: 'stats', status: 'running', operationId })
  const questions = [{ id: 'mode', question: 'Choose', options: [{ label: 'A' }, { label: 'B' }] }]
  const answers = [{ id: 'mode', selected: ['A'] }]
  const ask = callId => {
    const event = s.append('tool/call', {
      turn: 1, step: 1, name: 'ask_user_question', callId, arguments: JSON.stringify({ questions }),
    })
    onSessionEvent(ctx, state, settings, s, event)
    return tool.execute({ questions }, { agent: worker, callId, signal: t.signal })
  }
  const result = ask('first')
  assert.equal(desktopCalls, 0)
  const { space } = await (await post('collaboration', { workflowId: flow.id })).json()
  assert.deepEqual(space.agents[0].attention.questions, ['Choose'])
  assert.doesNotMatch(JSON.stringify(space), /"options"|"instance"|"prompt"/)
  assert.equal(userQuestions.answer(worker, 'first', { answers }), false)
  const call = async (name, args, fail = false) => {
    const { result } = await handleJsonRpc({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
    }, api)
    assert.equal(!!result.isError, fail, result.content[0].text)
    if (!fail) return JSON.parse(result.content[0].text)
  }
  const decision = async () => {
    const snapshot = await call('dsh_workflow', { workflowId: flow.id, timeoutMs: 1000 })
    const q = snapshot.tasks[0].pendingQuestion
    assert.match(snapshot.next, /current conversation/)
    assert.equal(q.operationId, operationId)
    assert.ok(q.instance)
    return { worker: q.worker, workflowId: q.workflowId, operationId, instance: q.instance, answers }
  }
  const reply = await decision()
  assert.equal((await post('answer', reply)).status, 400)
  await call('dsh_answer', { worker: 'stats', answers }, true)
  assert.equal((await call('dsh_answer', reply)).answered, true)
  assert.deepEqual((await result).answers, answers)
  const second = ask('second')
  await call('dsh_answer', reply, true)
  const current = await decision()
  assert.notEqual(current.instance, reply.instance)
  assert.equal((await call('dsh_answer', current)).answered, true)
  assert.deepEqual((await second).answers, answers)
  assert.equal(desktopCalls, 0)
  assert.equal(state.openQuestions.size, 0)
  await userQuestions.ask({ questions })
  await userQuestions.ask({ agent: worker, questions: [{
    ...questions[0], detail: 'Review', intent: { kind: 'approval', approve: 'A', reject: 'B' },
  }] })
  assert.equal(desktopCalls, 2)

  if (version === '0.4.0-rc.2' || ptc) {
    const { ApprovalService, setApprovalPolicy } = await load('user-approval')
    const { Service } = await import('../node_modules/dsh-' + version + '/node_modules/@deepseek-ai/cordis/lib/index.js')
    root.provide('sessionProjections')
    root.set('sessionProjections', {
      register: def => ({ stateOf: session => session.snapshotEvents().reduce((x, e) => def.apply(x, e), def.init()) }),
    })
    const approval = new ApprovalService(root, { policy: 'ask' })
    await approval[Service.init]()
    const host = Promise.withResolvers()
    const reached = Promise.withResolvers()
    root.on('approval/request', () => { reached.resolve(); return host.promise })
    const request = { agent: worker, toolName: 'bash', callId: 'shell', reason: 'read outside workspace' }
    const reply = approval.request(request)
    await reached.promise
    const status = await call('dsh_status', { worker: 'stats' })
    assert.equal(status.status, 'waiting')
    const [item] = status.pendingDecisions
    assert.equal(item.presentation, 'host')
    assert.equal(item.toolName, 'bash')
    assert.equal(item.reason, request.reason)
    const wait = await call('dsh_workflow', { workflowId: flow.id, timeoutMs: 10000 })
    assert.equal(wait.pendingDecisions[0].instance, item.instance)
    host.resolve('rejected')
    assert.equal(await reply, 'rejected')
    setApprovalPolicy(s, 'never')
    assert.equal(await approval.request(request), 'rejected')
    assert.equal(s.snapshotEvents().filter(e => e.type === 'approval/asked').length, 2)
    assert.equal((await call('dsh_status', { worker: 'stats' })).pendingDecisions, undefined)
  }
})

test('Cordis requires explicit desktop authentication without blocking legacy routes', async t => {
  const { Context, Service } = await import('../node_modules/dsh-' + version + '/node_modules/@deepseek-ai/cordis/lib/index.js')
  const { registerDashboard } = await plugin('dashboard.js')
  const ctx = new Context()
  let route
  class Connection extends Service {
    constructor(ctx) { super(ctx, 'connection') }
    get fetch() { return { register(value) { route = value; return () => { route = undefined } } } }
    admit(request) { return this.authentication.authenticate(request) }
  }
  new Connection(ctx)
  const calls = []
  const app = ctx.plugin({ apply(scope) {
    registerDashboard(scope, { codexHooks: action => { calls.push(action); return {} } }, undefined, {})
  } })
  t.after(() => app.dispose())
  await new Promise(resolve => setImmediate(resolve))
  const post = action => route.fetch(new Request('http://dsh.internal/api/subagent-bridge', {
    method: 'POST', headers: { host: '127.0.0.1:12345', cookie: 'dsh-desktop-session=test', 'x-bridge-panel': '1' },
    body: JSON.stringify({ action: 'codexHooks', args: { action, confirm: action !== 'status' } }),
  }))
  assert.equal((await route.fetch(new Request('http://dsh.internal/api/subagent-bridge?asset=probe'))).status, 200)
  assert.equal((await post('install')).status, 403)
  const provider = ctx.plugin({ apply(scope) {
    scope.provide('connection.authentication', { authenticate: ({ headers }) =>
      headers.cookie === 'dsh-desktop-session=test' ? { peer: { principal: { kind: 'owner' } } } : {} })
  } })
  t.after(() => provider.dispose())
  let failure
  ctx.inject(['connection'], bare => {
    try { bare.connection.admit({ headers: {} }) } catch (error) { failure = error.message }
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.match(failure, /connection.authentication.*without inject/)
  for (const action of ['status', 'install', 'remove']) assert.equal((await post(action)).status, 200)
  assert.deepEqual(calls, ['status', 'install', 'remove'])
})

if (v04) test('the Codex bundle tool is hidden only for the delegated DSH scope', async t => {
  const { Context } = await import('../node_modules/dsh-' + version + '/node_modules/@deepseek-ai/cordis/lib/index.js')
  const { createScope } = await load('scope')
  const { ToolsService } = await load('tools')
  const { scopeTools, releaseTools } = await plugin('context.js')
  const root = new Context()
  root.provide('systemPrompt', { tools() {} })
  const tools = new ToolsService(root)
  let entries
  t.after(tools.setRoot({
    include(source) { entries = source; return () => { entries = undefined } },
    getAll: viewer => entries.getAll(viewer),
    get: (name, viewer) => entries.get(name, viewer),
  }))
  // Reproduce the official bundle registration without launching Codex or using credentials.
  for (const name of ['read', 'bash', 'subagent_codex']) tools.register({
    name, description: 'test', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: () => '' }, execute: async () => '',
  })
  const worker = { id: 'delegated' }, other = { id: 'ordinary' }
  const scope = createScope(root, worker)
  t.after(() => scope.dispose())
  worker.ctx = scope.ctx
  const ctx = { get: n => n === 'agents' ? new Map([[worker.id, worker]]) : undefined }
  const op = { operationId: 'op', sessionId: worker.id, type: 'research' }
  const state = {}
  const visible = agent => tools.getAll(agent).some(tool => tool.name === 'subagent_codex')
  assert.equal(visible(worker), true)
  scopeTools(ctx, state, op)
  assert.equal(visible(worker), false)
  assert.equal(visible(other), true)
  releaseTools(state, op)
  assert.equal(visible(worker), true)
  const repair = { ...op, workflowId: 'flow', taskName: 'review', operationId: 'fix' }
  state.workflows = new Map([['flow', { control: { worker: 'review', repairFor: 'op' } }]])
  scopeTools(ctx, state, repair)
  assert.equal(tools.getAll(worker).length, 0)
  assert.equal(visible(other), true)
  releaseTools(state, repair)
  assert.equal(visible(worker), true)
})
