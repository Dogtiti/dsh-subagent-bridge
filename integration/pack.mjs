// Keep release module identities distinct when the host reloads only the
// package entry in a long-running process. Do not modify the checkout.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const { name, version } = JSON.parse(await readFile('package.json', 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/, 'Use X.Y.Z or X.Y.Z-rc.N')
if (process.env.RELEASE_TAG) {
  assert.equal(process.env.RELEASE_TAG, 'v' + version, 'Release tag must match package.json')
}

const output = resolve('output')
await mkdir(output, { recursive: true })
const stage = await mkdtemp(join(output, 'pack-'))
const pack = (cwd, ...args) => JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', ...args], { cwd }))[0]
try {
  const { files } = pack(process.cwd(), '--dry-run')
  const internal = 'src-' + version
  const releasePath = path => path.replace(/^src\//, internal + '/')
  for (const { path } of files) {
    const target = join(stage, releasePath(path))
    await mkdir(dirname(target), { recursive: true })
    if (path === 'index.js') {
      const source = await readFile(path, 'utf8')
      await writeFile(target, source.replaceAll("'./src/", "'./" + internal + "/"))
    } else if (path === 'ORCHESTRATION.md') {
      const guide = await readFile(path, 'utf8')
      await writeFile(target, guide.replaceAll('](src/', '](' + internal + '/'))
    } else if (path === 'package.json') {
      const manifest = JSON.parse(await readFile(path, 'utf8'))
      manifest.publishConfig.tag = version.includes('-rc.') ? 'next' : 'latest'
      manifest.files = manifest.files.map(releasePath)
      await writeFile(target, JSON.stringify(manifest, null, 2) + '\n')
    } else await copyFile(path, target)
  }
  const archive = pack(stage, '--pack-destination', output)
  assert.equal(archive.name, name)
  assert.equal(archive.version, version)
  assert.equal(archive.filename, name + '-' + version + '.tgz')
  assert.deepEqual(archive.files.map(file => file.path).sort(), files.map(file => releasePath(file.path)).sort())
  console.log(JSON.stringify(archive, null, 2))
} finally {
  await rm(stage, { recursive: true, force: true })
}
