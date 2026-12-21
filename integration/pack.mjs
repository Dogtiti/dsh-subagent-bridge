// Keep release module identities distinct when the host reloads only the
// package entry in a long-running process. Do not modify the checkout.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const { name, version, repository } = JSON.parse(await readFile('package.json', 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/, 'Use X.Y.Z or X.Y.Z-rc.N')
if (process.env.RELEASE_TAG) {
  assert.equal(process.env.RELEASE_TAG, 'v' + version, 'Release tag must match package.json')
}

await import('./build.mjs')
const client = await readFile('dist/client.js')

// Ship notices with the existing archive license, outside the loadable JS.
async function clientNotices() {
  const notices = [await readFile('ui/components/ui/LICENSE', 'utf8')]
  for (const dependency of ['@base-ui/react', '@base-ui/utils', '@floating-ui/dom', '@floating-ui/core',
    '@floating-ui/utils', '@floating-ui/react-dom', 'class-variance-authority', 'clsx', 'lucide-react',
    'tailwindcss', 'use-sync-external-store']) {
    const license = dependency === 'clsx' ? 'license' : 'LICENSE'
    notices.push(dependency + '\n' + await readFile(join('node_modules', dependency, license), 'utf8'))
  }
  return '\nThird-party notices\n\n' + notices.join('\n')
}
const output = resolve(process.env.BRIDGE_PACK_DIR || 'output')
await mkdir(output, { recursive: true })
const stage = await mkdtemp(join(output, 'pack-'))
const pack = (cwd, ...args) => JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', ...args], { cwd }))[0]
try {
  const { files } = pack(process.cwd(), '--dry-run')
  assert.ok(files.some(f => f.path === 'dist/client.js'))
  assert.ok(!files.some(f => /^(ui|panel|node_modules)\/|\.(map|tsx?|css)$/.test(f.path)))
  // Reinstalling a local RC can change its server code without changing its
  // version. A deterministic directory also invalidates transitive ESM imports.
  const digest = createHash('sha256')
  for (const file of files.map(f => f.path).filter(path =>
    path.startsWith('lib/') || ['dist/client.js', 'package.json', 'cordis.patch.yml'].includes(path)).sort()) {
    digest.update(file).update('\0').update(await readFile(file)).update('\0')
  }
  // Stamp both loaded modules, independently of the replaceable on-disk manifest.
  const buildId = digest.digest('hex').slice(0, 12)
  const internal = 'server-' + version + '-' + buildId
  const releasePath = path => path === 'dist/client.js' ? 'client.js' : path.replace(/^lib\//, internal + '/')
  // Keep a stable host entrypoint and a versioned ESM graph, including the Hook.
  await writeFile(join(stage, 'index.js'), "export * from './" + internal + "/server/index.js'\n")
  for (const { path } of files) {
    const target = join(stage, releasePath(path))
    await mkdir(dirname(target), { recursive: true })
    if (path === 'dist/client.js' || path === 'lib/server/constants.js') {
      const code = path === 'dist/client.js' ? client.toString() : await readFile(path, 'utf8')
      assert.ok(code.includes('bridge-source'), 'Missing build marker in ' + path)
      const stamped = code.replaceAll('bridge-source', buildId)
      if (path === 'dist/client.js') {
        const size = gzipSync(stamped).length
        console.error('Studio gzip ' + (size / 1024).toFixed(2) + ' KiB' + (size > 88 * 1024 ? ' (above 88 KiB target)' : ''))
        assert.ok(size <= 96 * 1024, 'Studio client exceeds the 96 KiB gzip budget')
      }
      await writeFile(target, stamped)
    } else if (path === 'LICENSE') {
      await writeFile(target, await readFile(path, 'utf8') + await clientNotices())
    } else if (path === 'README.md' || path === 'README.zh-CN.md') {
      // Preview branch assets on GitHub, but pin external docs to the release on npm.
      const raw = repository.url.replace('github.com', 'raw.githubusercontent.com')
      const readme = await readFile(path, 'utf8')
      await writeFile(target, readme
        .replaceAll('src="docs/media/', `src="${raw}/v${version}/docs/media/`)
        .replaceAll('](docs/', `](${repository.url}/blob/v${version}/docs/`))
    } else if (path === 'ORCHESTRATION.md') {
      const guide = await readFile(path, 'utf8')
      await writeFile(target, guide.replaceAll('](server/prompts.ts)', '](' + internal + '/server/prompts.js)'))
    } else if (path === 'package.json') {
      const manifest = JSON.parse(await readFile(path, 'utf8'))
      manifest.bridgeBuildId = buildId
      manifest.exports['.'] = './index.js'
      manifest.exports['./client'] = './client.js'
      delete manifest.devDependencies
      delete manifest.scripts
      manifest.publishConfig.tag = version.includes('-rc.') ? 'next' : 'latest'
      manifest.files = ['index.js', ...manifest.files.map(releasePath)]
      await writeFile(target, JSON.stringify(manifest, null, 2) + '\n')
    } else await copyFile(path, target)
  }
  const archive = pack(stage, '--pack-destination', output)
  assert.equal(archive.name, name)
  assert.equal(archive.version, version)
  assert.equal(archive.filename, name + '-' + version + '.tgz')
  assert.deepEqual(archive.files.map(file => file.path).sort(), ['index.js', ...files.map(file => releasePath(file.path))].sort())
  console.log(JSON.stringify(archive, null, 2))
} finally {
  await rm(stage, { recursive: true, force: true })
}
