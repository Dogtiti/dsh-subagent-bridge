import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { link, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createApi, createBridgeServer, handleJsonRpc, loadWorkers } from '../lib/server/index.js'
import { resolveSettings } from '../lib/server/settings.js'
import { dashboardRoute } from '../lib/server/dashboard.js'
import { codexHooks } from '../lib/server/codex-hooks.js'
import { install110 } from './fixtures/codex-1.1.0.mjs'
import { runHook } from '../lib/server/codex-hook.js'

const original = {
  hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo existing' }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo test' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }],
  },
}
const user = { hook_event_name: 'UserPromptSubmit', prompt: 'test-secret-user-message', session_id: 'private' }
const tool = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } }
async function fixture(t) {
  const home = await mkdtemp(join(process.cwd(), ".hook test's-"))
  const file = join(home, 'hooks.json')
  const settings = resolveSettings({
    endpointFile: join(home, 'endpoint.json'),
    workersFile: join(home, 'workers.json'),
    orchestrator: { executor: 'p/a' },
  })
  const state = {}
  const api = createApi({ get: () => undefined }, state, settings)
  const manage = codexHooks(settings, state, home)
  api.codexHooks = manage
  t.after(async () => {
    await state.saving
    await rm(home, { recursive: true, force: true })
  })
  const profile = (mode, cwd) => api.configure({ cwd, profile: { mode, planner: 'caller', executor: 'p/a' } })
  const read = async () => JSON.parse(await readFile(file, 'utf8'))
  return { home, file, api, settings, state, manage, read, profile }
}

function execute(command, input, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], { env: { ...process.env, ...env } })
    child.on('error', reject)
    let text = '',
      err = ''
    child.stdout.on('data', (buf) => (text += buf))
    child.stderr.on('data', (buf) => (err += buf))
    child.on('close', (code) => {
      try {
        assert.equal(code, 0, err)
        resolve(JSON.parse(text))
      } catch (error) {
        reject(error)
      }
    })
    child.stdin.end(JSON.stringify(input))
  })
}

test('Codex user configuration merges, backs up, repairs and removes only its own entries', async (t) => {
  const h = await fixture(t)
  const old = JSON.stringify(original)
  await writeFile(h.file, old)
  assert.equal((await h.manage('status')).installed, false)
  assert.equal((await h.manage('install')).backedUp, true)
  const first = await h.read()
  assert.deepEqual(first.hooks.Stop, original.hooks.Stop)
  assert.equal(first.hooks.UserPromptSubmit.length, 2)
  assert.equal(first.hooks.PreToolUse.length, 2)
  assert.equal((await stat(h.file)).mode & 0o777, 0o600)
  const backup = (await readdir(h.home)).find((name) => name.endsWith('.bak'))
  assert.equal(await readFile(join(h.home, backup), 'utf8'), old)
  assert.equal((await h.manage('install')).changed, undefined)
  assert.deepEqual(await h.read(), first)
  const label = first.hooks.PreToolUse[1].hooks[0]
  assert.equal(label.statusMessage, 'DSH · Checking execution mode')
  assert.equal(first.hooks.UserPromptSubmit[1].hooks[0].statusMessage, 'DSH · Reading orchestration policy')
  label.statusMessage = 'DSH · 检查执行方式'
  await writeFile(h.file, JSON.stringify(first))
  assert.equal((await h.manage('status')).needsUpdate, false)
  assert.equal((await h.manage('install')).changed, undefined)
  assert.deepEqual(await h.read(), first)
  label.timeout++
  await writeFile(h.file, JSON.stringify(first))
  assert.equal((await h.manage('status')).needsUpdate, true)
  first.hooks.PreToolUse.pop()
  await writeFile(h.file, JSON.stringify(first))
  assert.equal((await h.manage('status')).needsUpdate, true)
  await h.manage('install')
  assert.equal((await h.manage('status')).needsUpdate, false)
  const updated = await h.read()
  updated.hooks.UserPromptSubmit[1].hooks.push({ type: 'command', command: 'other' })
  await writeFile(h.file, JSON.stringify(updated))
  await h.manage('remove')
  const expected = structuredClone(original)
  expected.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', command: 'other' }] })
  assert.deepEqual(await h.read(), expected)
  assert.deepEqual(await readdir(join(h.home, 'dsh-subagent-bridge')), [])
  assert.equal((await h.manage('remove')).installed, false)
})

test('legacy manual instructions require explicit upgrade and a backup', async t => {
  const h = await fixture(t)
  await h.profile('manual')
  const registry = await readFile(h.settings.workersFile, 'utf8')
  const { path, script, folder } = await install110(h.home, h.settings)
  const raw = await readFile(h.file, 'utf8')
  assert.equal((await h.manage('status')).needsUpdate, true)
  assert.equal(await readFile(path, 'utf8'), script)
  assert.equal(await readFile(h.file, 'utf8'), raw)
  assert.equal((await h.manage('install')).changed, true)
  assert.equal((await h.manage('status')).needsUpdate, false)
  assert.equal((await h.manage('install')).changed, undefined)
  const backup = (await readdir(h.home)).find(f => f.endsWith('.bak'))
  assert.equal(await readFile(join(h.home, backup), 'utf8'), raw)
  assert.equal(await readFile(h.settings.workersFile, 'utf8'), registry)
  assert.equal(h.api.policy().profile.mode, 'manual')
  assert.equal((await readdir(folder)).length, 1)
  await h.manage('remove')
  assert.deepEqual((await h.read()).hooks, {})
  assert.deepEqual(await readdir(folder), [])
})

test('a self-consistent filename is insufficient for an unknown or altered helper', async t => {
  const h = await fixture(t)
  const { path, script } = await install110(h.home, h.settings, source => source + '\n// unreviewed change\n')
  assert.equal((await h.manage('status')).needsUpdate, true)
  assert.equal(await readFile(path, 'utf8'), script)
  const valid = await install110(h.home, h.settings)
  // Both bytes and configuration are approved, but the name no longer matches.
  await writeFile(path, valid.script)
  const raw = await readFile(h.file, 'utf8')
  await writeFile(h.file, raw.replaceAll(basename(valid.path), basename(path)))
  assert.equal((await h.manage('status')).needsUpdate, true)
  await writeFile(h.file, raw)
  await writeFile(valid.path, valid.script + '\n')
  assert.equal((await h.manage('status')).needsUpdate, true)
  await rm(valid.path)
  assert.equal((await h.manage('status')).needsUpdate, true)
  await symlink(path, valid.path)
  await assert.rejects(h.manage('status'), { diagnostic: { code: 'hookFile' } })
  await rm(valid.path)
  await link(path, valid.path)
  await assert.rejects(h.manage('install'), { diagnostic: { code: 'hookFile' } })
})

test('current and legacy helpers cannot be mixed in one installation', async t => {
  const h = await fixture(t)
  await h.manage('install')
  const current = await h.read()
  await install110(h.home, h.settings)
  const previous = await h.read()
  current.hooks.PreToolUse = previous.hooks.PreToolUse
  await writeFile(h.file, JSON.stringify(current))
  assert.equal((await h.manage('status')).needsUpdate, true)
})

test('neither status nor repair follows a linked helper directory', async t => {
  const h = await fixture(t)
  const { folder, path, script } = await install110(h.home, h.settings)
  const moved = join(h.home, 'other')
  await rename(folder, moved)
  await symlink(moved, folder)
  for (const action of ['status', 'install', 'remove'])
    await assert.rejects(h.manage(action), { diagnostic: { code: 'hookDirectory' } })
  assert.equal(await readFile(path, 'utf8'), script)
})

test('compatibility pins both events, the exact command and the full local configuration', async t => {
  const h = await fixture(t)
  await h.manage('install')
  const { hooks } = await h.read()
  const legacy = hooks.UserPromptSubmit[0].hooks[0]
  for (const change of [
    x => x.PreToolUse.pop(),
    x => x.PreToolUse.push(x.PreToolUse[0]),
    x => { x.PreToolUse[0].matcher = 'Bash' },
    x => { x.UserPromptSubmit[0].hooks[0].timeout++ },
    x => { x.UserPromptSubmit[0].hooks[0].command = 'other ' + legacy.command },
    x => { x.UserPromptSubmit[0].hooks[0].command = legacy.command.replace(process.execPath, '/different/node') },
  ]) {
    const copy = structuredClone(hooks)
    change(copy)
    await writeFile(h.file, JSON.stringify({ hooks: copy }))
    assert.equal((await h.manage('status')).needsUpdate, true)
  }
  await writeFile(h.file, JSON.stringify({ hooks }))
  for (const changed of [
    { endpointFile: join(h.home, 'another-endpoint') },
    { workersFile: join(h.home, 'another-registry') },
    { orchestrator: { mode: 'strict' } },
  ]) {
    const manage = codexHooks({ ...h.settings, ...changed }, h.state, h.home)
    assert.equal((await manage('status')).needsUpdate, true)
  }
  assert.equal((await h.manage('status')).needsUpdate, false)
  const changed = codexHooks({ ...h.settings, orchestrator: { mode: 'strict' } }, h.state, h.home)
  assert.equal((await changed('install')).changed, true)
  assert.equal((await changed('status')).needsUpdate, false)
  assert.equal((await h.manage('status')).needsUpdate, true)
})

test('corrupt or linked hook files are left alone', async (t) => {
  const h = await fixture(t)
  for (const raw of ['bad json', 'null', '{"hooks":{"PreToolUse":{}}}']) {
    await writeFile(h.file, raw)
    await assert.rejects(h.manage('install'), { diagnostic: { code: 'hookJson' } })
    assert.equal(await readFile(h.file, 'utf8'), raw)
  }
  await rm(h.file)
  const target = join(h.home, 'test.json')
  await writeFile(target, '{}')
  await symlink(target, h.file)
  await assert.rejects(h.manage('install'), { diagnostic: { code: 'hookFile' } })
  assert.equal(await readFile(target, 'utf8'), '{}')
})

test('only same-origin local owner panel actions can install a fixed hook, not MCP', async (t) => {
  const h = await fixture(t)
  const route = dashboardRoute({}, h.api)
  const call = (args, headers = {}) =>
    route.fetch(
      new Request('http://dsh.internal/api/subagent-bridge', {
        method: 'POST',
        headers: { host: 'localhost:3333', origin: 'http://localhost:3333', 'x-bridge-panel': '1', ...headers },
        body: JSON.stringify({ action: 'codexHooks', args }),
      }),
    )
  const args = { action: 'install', confirm: true, home: 'do-not-use', command: 'do-not-use' }
  const remote = await call(args, { origin: 'http://example.org' })
  assert.equal(remote.status, 403)
  assert.equal((await remote.json()).code, 'hookLocalOnly')
  assert.equal((await call(args, { origin: 'http://other', host: 'other' })).status, 403)
  const unconfirmed = await call({ ...args, confirm: false })
  assert.equal(unconfirmed.status, 400)
  assert.equal((await unconfirmed.json()).code, 'hookConfirmation')
  const unknown = await call({ ...args, action: 'execute' })
  assert.equal(unknown.status, 400)
  assert.deepEqual(await unknown.json(), { code: 'hookAction', error: 'Unknown hook action.' })
  assert.equal((await call(args, { 'sec-fetch-site': 'cross-site' })).status, 403)
  await assert.rejects(h.read(), /ENOENT/)
  const rpc = await handleJsonRpc(
    { id: 1, method: 'tools/call', params: { name: 'codexHooks', arguments: args } },
    h.api,
  )
  assert.ok(rpc.error || rpc.result?.isError)
  assert.equal((await call(args)).status, 200)
  assert.doesNotMatch(JSON.stringify(await h.read()), /do-not-use/)
  assert.equal((await (await call({ action: 'status' })).json()).installed, true)
  assert.equal((await call({ action: 'remove', confirm: true })).status, 200)
  assert.deepEqual((await h.read()).hooks, {})
})

for (const version of ['current', '1.1.0']) {
  test(version + ' hooks query loopback MCP, omit prompts and honor project modes, even offline', t =>
    exerciseHooks(t, version))
}

async function exerciseHooks(t, version) {
  const h = await fixture(t)
  const token = randomBytes(24).toString('base64url')
  const calls = []
  const bridge = createBridgeServer({
    port: 0,
    token,
    api: {
      policy(args) {
        calls.push(args)
        return h.api.policy(args)
      },
    },
  })
  await bridge.listen()
  t.after(() => bridge.close())
  await writeFile(h.settings.endpointFile, JSON.stringify({ port: bridge.port, token }))
  if (version === '1.1.0') await install110(h.home, h.settings)
  else await h.manage('install')
  assert.equal((await h.manage('status')).needsUpdate, version === '1.1.0')
  const json = await h.read()
  assert.ok(!JSON.stringify(json).includes(token))
  const run = (event, env) =>
    execute(json.hooks[event.hook_event_name][0].hooks[0].command, { cwd: h.home, ...event }, env)
  assert.equal(h.api.policy().profile.mode, 'auto')
  const auto = await run(user)
  assert.equal(auto.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
  assert.match(auto.hookSpecificOutput.additionalContext, /Automatically use/)
  assert.doesNotMatch(JSON.stringify(auto), /test-secret/)
  assert.ok((await h.manage('status')).lastSeenAt)
  assert.deepEqual(await run(tool), {})
  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => Object.keys(c).sort().join(',') === 'cwd,hook,signal'))
  const matcher = new RegExp(json.hooks.PreToolUse[0].matcher)
  assert.ok(matcher.test('mcp__dsh_bridge__dsh_dispatch'))
  for (const removed of ['codex_dispatch', 'claude_dispatch'])
    assert.equal(matcher.test('mcp__dsh_bridge__' + removed), false)
  await h.profile('manual')
  if (version === '1.1.0') assert.match((await run(user)).hookSpecificOutput.additionalContext, /only when explicitly/)
  else {
    assert.deepEqual(await run(user), {})
    assert.ok(matcher.test('mcp__dsh_bridge__dsh_orchestrate'))
    const dispatch = { ...tool, session_id: user.session_id, tool_name: 'mcp__dsh_bridge__dsh_orchestrate' }
    const args = { goal: 'check', cwd: h.home, tasks: [] }
    for (const prompt of [
      '我希望你用三个subagent来review目前整体的sdk代码', '用 Codex 自带的三个 subagent，不要用 DSH',
      '你为什么调用了dsh？', 'Use DSH? No', '用 DSH 审查，不要用 DSH', '用 DSH 审查代码，先不要执行，只给方案',
      '用 DSH 审查代码，算了，改用原生代理', '用 DSH 和用原生代理有什么区别', '编排模式：只给计划',
      '用 DSH 审查代码，先不要执行', 'Use DSH to review. Plan only.', 'Use DSH to test, use native agents instead',
      'Use DSH to review, do not execute', '用 DSH', '“用 DSH 检查代码”是示例',
    ]) {
      assert.deepEqual(await run({ ...user, prompt }), {}, prompt)
    }
    for (const tool_name of ['spawn_agent', 'Agent', 'Bash', 'mcp__dsh_bridge__dsh_cancel', 'mcp__dsh_bridge__dsh_workflow'])
      assert.deepEqual(await run({ ...tool, tool_name }), {})
    for (const name of ['orchestrate', 'spawn', 'batch', 'dispatch', 'task', 'followup'])
      assert.equal((await run({ ...dispatch, tool_name: 'mcp__dsh_bridge__dsh_' + name })).hookSpecificOutput.permissionDecision, 'deny')
    await assert.rejects(h.api.orchestrate(args), /explicit DSH/)
    await assert.rejects(h.api.batch(args), /explicit DSH/)
    for (const prompt of ['请用 DSH 审查', '编排模式：检查代码', 'Use DSH to review']) {
      const result = await run({ ...user, prompt })
      const manualGrant = result.hookSpecificOutput.additionalContext.match(/manualGrant=([a-f0-9.]+)/)[1]
      const check = { ...dispatch, tool_input: { manualGrant } }
      assert.deepEqual(await run(check), {})
      assert.equal((await run({ ...check, session_id: 'other' })).hookSpecificOutput.permissionDecision, 'deny')
      assert.equal((await run({ ...check, tool_input: { manualGrant, cwd: process.cwd() } })).hookSpecificOutput.permissionDecision, 'deny')
      if (prompt.startsWith('Use')) {
        await assert.rejects(h.api.orchestrate({ ...args, manualGrant }), /Supply 1–24 tasks/)
      } else await run(user)
      await assert.rejects(h.api.orchestrate({ ...args, manualGrant }), /explicit DSH/)
    }
    assert.ok(calls.every(c => Object.keys(c).sort().join(',') === 'cwd,hook,signal'))
  }
  await h.profile('off', h.home)
  assert.deepEqual(await run(user), {})
  if (version === 'current') {
    assert.ok(matcher.test('mcp__dsh_bridge__dsh_workflow'))
    for (const name of ['batch', 'orchestrate', 'workflow']) {
      const event = { ...tool, tool_name: 'mcp__dsh_bridge__dsh_' + name, tool_input: { action: 'rerun' } }
      assert.equal((await run(event)).hookSpecificOutput.permissionDecision, 'deny')
    }
    for (const action of ['cancel', 'status', 'accept', 'reparse'])
      assert.deepEqual(await run({ ...tool, tool_name: 'mcp__dsh_bridge__dsh_workflow', tool_input: { action } }), {})
    assert.deepEqual(await run({ ...tool, tool_name: 'spawn_agent' }), {})
  }
  await assert.rejects(h.api.orchestrate({ cwd: h.home, goal: 'go' }), /disabled/)
  await h.profile('strict', h.home)
  assert.match((await run({ ...user, cwd: join(h.home, 'src') })).hookSpecificOutput.additionalContext, /required/)
  assert.equal((await run(tool)).hookSpecificOutput.permissionDecision, 'deny')
  const dispatch = { ...tool, tool_name: 'mcp__dsh_bridge__dsh_dispatch' }
  assert.equal((await run(dispatch, { DSH_BRIDGE_REVERSE: '1' })).hookSpecificOutput.permissionDecision, 'deny')
  assert.deepEqual(await run({ ...tool, tool_input: { command: 'git status --short' } }), {})
  assert.equal(h.state.workflows.size, 0)
  await bridge.close()
  assert.match((await run(user)).hookSpecificOutput.additionalContext, /offline/)
  assert.match(
    (await run({ ...tool, cwd: join(h.home, 'src') })).hookSpecificOutput.permissionDecisionReason,
    /unavailable/,
  )
  assert.deepEqual(await run({ ...tool, cwd: process.cwd() }), {})
}

test('strict offline policy guards supported shortcuts while allowing inspection and workflows', async (t) => {
  const h = await fixture(t)
  await h.profile('strict')
  const check = (name, command) =>
    runHook(h.settings, { ...tool, tool_name: name, tool_input: { command }, cwd: h.home })
  for (const name of ['apply_patch', 'spawn_agent', 'mcp__dsh-bridge__dsh_spawn', 'mcp__dsh__dsh_batch', 'Agent']) {
    assert.equal((await check(name)).hookSpecificOutput.permissionDecision, 'deny')
  }
  for (const cmd of [
    'npm run build',
    'ls > out',
    'cat file; echo done',
    'git diff --output=patch',
    'rg --pre /custom',
  ]) {
    assert.equal((await check('Bash', cmd)).hookSpecificOutput.permissionDecision, 'deny')
  }
  for (const cmd of ['pwd', 'git status', 'git diff --stat', 'cat src/api.js', 'rg pattern src'])
    assert.deepEqual(await check('Bash', cmd), {})
  assert.deepEqual(await check('mcp__dsh__dsh_workflow'), {})
  assert.deepEqual(await check('mcp__dsh__dsh_orchestrate'), {})
  const restored = {}
  const fresh = createApi({ get: () => undefined }, restored, h.settings)
  await loadWorkers(h.settings, restored)
  assert.equal(fresh.policy().profile.mode, 'strict')
  await assert.rejects(h.profile('invalid'), /Invalid orchestration mode/)
  await assert.rejects(h.manage('execute'), { diagnostic: { code: 'hookAction' } })
})

test('pre-upgrade and expired grants cannot start work, even if the old helper was trusted', async t => {
  const h = await fixture(t)
  await h.profile('manual')
  const cwd = await realpath(h.home)
  const hash = value => createHash('sha256').update(value).digest('hex')
  const slot = hash(user.session_id)
  const manualGrant = slot + '.' + randomBytes(24).toString('hex')
  const path = h.settings.workersFile + '.manual-' + slot
  for (const [proof, expires] of [
    [[cwd, manualGrant], Date.now() + 600000],
    [['manual-v2', cwd, manualGrant], Date.now() - 1],
  ]) {
    await writeFile(path, JSON.stringify({ digest: hash(JSON.stringify(proof)), expires }))
    await assert.rejects(h.api.batch({ cwd, manualGrant, tasks: [] }), /explicit DSH/)
    const event = { ...tool, cwd, session_id: user.session_id, tool_name: 'mcp__dsh_bridge__dsh_workflow',
      tool_input: { action: 'rerun', manualGrant } }
    assert.equal((await runHook(h.settings, event)).hookSpecificOutput.permissionDecision, 'deny')
  }
  assert.equal(h.state.workflows.size, 0)
})

test('nested routing overrides inherit strict policy both online and offline', async (t) => {
  const h = await fixture(t)
  const nested = join(h.home, 'nested')
  h.settings.projectRoutes = { [nested]: { coding: 'p/child' }, [h.home]: { documentation: 'p/docs' } }
  await h.profile('strict', h.home)
  await h.api.configure({ cwd: nested, profile: { planner: 'caller', executor: 'p/a' } })
  const cwd = join(nested, 'src')
  const p = h.api.policy({ cwd }).profile
  assert.equal(p.mode, 'strict')
  assert.equal(p.routes.coding, 'p/child')
  assert.equal(p.routes.documentation, 'p/docs')
  const offline = await runHook({ ...h.settings, projectRoots: [nested] }, { ...tool, cwd })
  assert.equal(offline.hookSpecificOutput.permissionDecision, 'deny')
  await h.profile('off', nested)
  assert.deepEqual(await runHook(h.settings, { ...tool, cwd }), {})
})

test('desktop Hook actions require DSH to verify the forwarded local owner session', async () => {
  const cookie = 'dsh-desktop-session=test-session'
  const host = '127.0.0.1:12345'
  const calls = []
  let principal = 'owner'
  const connection = {
    admit({ headers }) {
      if (headers.cookie !== cookie) return { rejection: 401 }
      assert.deepEqual(headers, { host, cookie })
      return { peer: { principal: { kind: principal } } }
    },
  }
  const route = dashboardRoute({ connection }, { codexHooks: action => calls.push(action) })
  const post = (headers, confirm = true) => route.fetch(new Request('http://dsh.internal/api/subagent-bridge', {
    method: 'POST',
    headers: { host, cookie, 'x-bridge-panel': '1', ...headers },
    body: JSON.stringify({ action: 'codexHooks', args: { action: 'install', confirm } }),
  }))
  for (const headers of [
    { cookie: '' }, { cookie: 'dsh-desktop-session=invalid' }, { cookie: cookie + '; other=session' },
    { host: 'remote.invalid' }, { origin: 'null' }, { origin: 'https://example.org' }, { 'sec-fetch-site': 'cross-site' },
  ]) assert.equal((await post(headers)).status, 403)
  principal = 'guest'
  assert.equal((await post({})).status, 403)
  principal = 'owner'
  assert.equal((await post({}, false)).status, 400)
  assert.deepEqual(calls, [])
  assert.equal((await post({})).status, 200)
  assert.deepEqual(calls, ['install'])
})
