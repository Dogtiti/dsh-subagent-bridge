import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { install110 } from './fixtures/codex-1.1.0.mjs'

const root = resolve(process.env.BRIDGE_PACKAGE ?? '.')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const { apply, ...plugin } = await import(pathToFileURL(join(root, manifest.exports['.'])))
const buildId = manifest.bridgeBuildId ?? 'bridge-source'

if (process.env.BRIDGE_PACKAGE) {
  test('packaged READMEs link to their own release without bundling demos', async () => {
    for (const [file, lang] of [['README.md', 'en'], ['README.zh-CN.md', 'zh']]) {
      const readme = await readFile(join(root, file), 'utf8')
      assert.ok(readme.includes(`https://raw.githubusercontent.com/Dogtiti/dsh-subagent-bridge/v${manifest.version}/docs/media/collaboration-${lang}.webp`))
      assert.ok(readme.includes(`${manifest.repository.url}/blob/v${manifest.version}/docs/releases/`))
    }
    assert.ok(!(await readdir(root)).includes('docs'))
  })

  test('the packaged installer retires the 1.1.0 manual policy', async t => {
    const home = await mkdtemp(join(process.cwd(), '.hook-upgrade-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const dir = manifest.files.find(path => path.endsWith('/**/*.js')).split('/')[0]
    const load = file => import(pathToFileURL(join(root, dir, 'server', file)))
    const { resolveSettings } = await load('settings.js')
    const { codexHooks } = await load('codex-hooks.js')
    const settings = resolveSettings({ workersFile: join(home, 'workers.json'), endpointFile: join(home, 'endpoint.json') })
    const { script, path } = await install110(home, settings)
    const config = await readFile(join(home, 'hooks.json'), 'utf8')
    const manage = codexHooks(settings, {}, home)
    assert.equal((await manage('status')).needsUpdate, true)
    assert.equal(await readFile(path, 'utf8'), script)
    assert.equal(await readFile(join(home, 'hooks.json'), 'utf8'), config)
    assert.equal((await manage('install')).changed, true)
    assert.equal((await manage('status')).needsUpdate, false)
  })

  test('the extracted release matches the source package and versioned modules', async () => {
    const source = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    assert.equal(manifest.name, source.name)
    assert.equal(manifest.version, source.version)
    assert.equal(manifest.publishConfig.tag, source.version.includes('-rc.') ? 'next' : 'latest')
    assert.deepEqual(manifest.dependencies ?? {}, {})
    assert.equal(manifest.devDependencies, undefined)
    assert.equal(manifest.scripts, undefined)
    const modules = manifest.files.find(path => path.startsWith('server-' + source.version + '-'))
    assert.match(modules, /-[0-9a-f]{12}\/\*\*\/\*\.js$/)
    assert.equal(manifest.exports['.'], './index.js')
    assert.equal(manifest.exports['./client'], './client.js')
    const files = await readdir(root, { recursive: true })
    assert.ok(!files.some(f => /^(server|lib|dist|node_modules|ui|shared)\/|\.(tsx?|map)$/.test(f)))
    const dir = modules.split('/')[0]
    // Every executable TS module ships as JavaScript, with no build-time loader.
    const expected = []
    for (const part of ['server', 'shared']) {
      const sources = await readdir(new URL('../' + part + '/', import.meta.url))
      for (const f of sources) if (f.endsWith('.ts') && !f.endsWith('.d.ts'))
        expected.push(dir + '/' + part + '/' + f.replace(/\.ts$/, '.js'))
    }
    assert.deepEqual(files.filter(f => f.startsWith(dir + '/') && f.endsWith('.js')).sort(), expected.sort())
    assert.match(await readFile(join(root, 'ORCHESTRATION.md'), 'utf8'), new RegExp(dir + '/server/prompts\\.js'))
    const entry = await import(pathToFileURL(join(root, dir, 'server/index.js')))
    assert.equal(entry.apply, apply)
    const client = await readFile(join(root, 'client.js'), 'utf8')
    assert.match(buildId, /^[0-9a-f]{12}$/)
    assert.ok(modules.includes('-' + buildId + '/'))
    assert.ok(client.includes(buildId))
    assert.doesNotMatch(client, /bridge-source/)
    assert.match(client, /^window\.__ModuleLoader__\.load\(/)
    assert.doesNotMatch(client, /__STUDIO_CSS__|<iframe/)
  })
}

async function fixture(t) {
  const dir = await mkdtemp(join(process.cwd(), '.bridge-instance-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const port = async () => {
    const socket = createServer()
    await new Promise(done => socket.listen(0, '127.0.0.1', done))
    const port = socket.address().port
    await new Promise(done => socket.close(done))
    return port
  }
  const options = { dashboard: true, port: await port(), endpointFile: join(dir, 'endpoint.json'), workersFile: join(dir, 'workers.json') }
  function start(extra = {}) {
    const registered = []
    let stop, complete
    const ready = new Promise(resolve => { complete = resolve })
    const ctx = {
      logger: { info: () => complete('online'), warn: msg => complete(msg) },
      on: key => registered.push(key),
      inject: ([name], fn) => {
        registered.push(name)
        if (name === 'connection') fn({ inject() {}, effect: setup => setup(), connection: { fetch: { register: r => registered.push(r) } } })
      },
      effect: setup => { stop = setup() },
      get: () => undefined,
    }
    apply(ctx, { ...options, ...extra })
    let closed
    const close = () => closed ??= stop()
    t.after(close)
    return { close, ready, registered }
  }
  return { start, options, port, dir }
}

async function check(endpoint) {
  const res = await fetch(endpoint.url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'initialize', params: { protocolVersion: '2025-03-26' } }) })
  const { serverInfo } = (await res.json()).result
  assert.equal(serverInfo.version, manifest.version)
  assert.equal(serverInfo.buildId, buildId)
}

test('the running build stays pinned when another build replaces the same RC on disk', async t => {
  const { dir } = await fixture(t)
  const src = await mkdtemp(join(await mkdtemp(join(dir, 'lib-')), 'src-'))
  const path = join(src, 'constants.mjs')
  const constants = await readFile(new URL('../lib/server/constants.js', import.meta.url), 'utf8')
  await writeFile(path, constants.replaceAll('bridge-source', 'aaaaaaaaaaaa'))
  const replace = bridgeBuildId => writeFile(join(dir, 'package.json'), JSON.stringify({ version: manifest.version, bridgeBuildId }))
  await replace('aaaaaaaaaaaa')
  const live = await import(pathToFileURL(path))
  assert.equal(live.buildInfo().restartRequired, false)
  await replace('bbbbbbbbbbbb')
  assert.deepEqual(live.buildInfo(), {
    buildId: 'aaaaaaaaaaaa', installedBuildId: 'bbbbbbbbbbbb', restartRequired: true,
  })
})

test('normal plugin entry, panel, exclusive files, failed port bind, reload and token retention', async t => {
  const { start, options, port, dir } = await fixture(t)
  for (const key of ['runCodex', 'runClaude', 'parseClaudeOutput', 'parseCodexOutput', 'enterChain', 'leaveChain'])
    assert.equal(key in plugin, false)
  const first = start()
  assert.equal(await first.ready, 'online')
  assert.deepEqual(first.registered.slice(0, 2), ['session/event', 'connection'])
  assert.equal(first.registered.includes('tools'), false)
  const route = first.registered[2]
  assert.equal((await route.fetch(new Request('http://dsh.internal/api/subagent-bridge?embed=1'))).status, 404)
  const probe = await route.fetch(new Request('http://dsh.internal/api/subagent-bridge?asset=probe'))
  assert.deepEqual(await probe.json(), { enabled: true, buildId, installedBuildId: buildId, restartRequired: false })
  const routePost = (action, args) => route.fetch(new Request('http://dsh.internal/api/subagent-bridge', {
    method: 'POST', headers: { 'x-bridge-panel': '1' }, body: JSON.stringify({ action, args }),
  }))
  const view = await routePost('projects', { checkBuild: true })
  assert.equal(view.headers.get('x-bridge-build'), buildId)
  assert.equal(view.headers.get('x-bridge-installed'), buildId)
  assert.equal((await routePost('projects', {})).headers.get('x-bridge-installed'), null)
  assert.equal((await (await routePost('policy', {})).json()).buildId, buildId)
  const client = await readFile(join(root, manifest.exports['./client']), 'utf8')
  assert.match(client, /window\.__ModuleLoader__\.load/)
  assert.doesNotMatch(client, /iframe|reverseSession|bindReverseSettings|__STUDIO_CSS__/)
  execFileSync(process.execPath, ['--check', '--input-type=module'], { input: client })
  const original = await readFile(options.endpointFile, 'utf8')
  const endpoint = JSON.parse(original)
  await check(endpoint)
  const otherPort = await port()
  const alias = join(dir, 'alias')
  await symlink(dir, alias, 'dir')
  const workers = JSON.stringify({ version: 1, workers: [], preferences: { mode: 'manual' } })
  await writeFile(options.workersFile, workers)
  for (const opts of [
    { port: otherPort },
    { port: otherPort, endpointFile: join(dir, 'unused'), workersFile: join(alias, 'workers.json') },
    { endpointFile: join(dir, 'unused'), workersFile: join(dir, 'other') },
  ]) {
    const conflict = start(opts)
    assert.match(await conflict.ready, /file in use|EADDRINUSE/)
    assert.deepEqual(conflict.registered, [])
    await conflict.close()
    assert.ok(await readFile(options.endpointFile, 'utf8') === original)
    assert.ok(await readFile(options.workersFile, 'utf8') === workers)
    await check(endpoint)
  }
  await first.close()
  const second = start()
  assert.equal(await second.ready, 'online')
  await check(endpoint)
  await second.close()
  assert.deepEqual((await readdir(dir)).sort(), ['alias', 'endpoint.json', 'workers.json'])
})

test('disposal during startup and unreadable registries do not publish or overwrite files', async t => {
  const { start, dir, options } = await fixture(t)
  await start().close()
  assert.deepEqual(await readdir(dir), [])
  for (const content of ['{', '{"version":2,"workers":[]}']) {
    await writeFile(options.workersFile, content)
    const broken = start()
    assert.match(await broken.ready, /Cannot restore/)
    await broken.close()
    assert.deepEqual(await readdir(dir), ['workers.json'])
    assert.equal(await readFile(options.workersFile, 'utf8'), content)
  }
})
