import { hostCall } from './diagnostics.js'
import type { Settings, Worktree, Changes, TreeAction } from './types.js'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
async function git(cwd: string, args: string[], env = {}) {
  const { stdout } = await hostCall(() => exec('git', ['--literal-pathspecs', '-C', cwd, ...args], {
    env: { ...process.env, ...env },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30000,
  }), 'hostGit')
  return stdout
}

export async function createTree(settings: Settings, cwd?: string) {
  if (!cwd || !isAbsolute(cwd)) throw new Error('Worktree isolation requires an absolute repository root')
  const repo = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
  if ((await realpath(cwd)) !== (await realpath(repo))) throw new Error('Use the repository root for isolation')
  const base = (await git(repo, ['rev-parse', '--verify', 'HEAD'])).trim()
  const name = 'dsh-' + randomUUID()
  const branch = 'feat/' + name
  const path = resolve(settings.worktreeRoot, name, basename(repo))
  await mkdir(settings.worktreeRoot, { recursive: true, mode: 0o700 })
  await git(repo, ['worktree', 'add', '-b', branch, path, base])
  return { path, repo, base, branch }
}

export async function inspectTree(tree: Worktree, { action = 'summary', files, confirm }: TreeAction = {}): Promise<Changes> {
  if (!tree || tree.removed) throw new Error('No active bridge worktree')
  const { path, repo, base, branch } = tree
  if (
    (await git(path, ['branch', '--show-current'])).trim() !== branch ||
    (await git(path, ['rev-parse', '--show-toplevel'])).trim() !== (await realpath(path))
  ) {
    throw new Error('Worktree identity changed')
  }
  if (action === 'cleanup') {
    if (confirm !== true) throw new Error('Cleanup requires explicit confirmation')
    // Git refuses dirty trees. Keep the branch, including any commits.
    await git(repo, ['worktree', 'remove', path])
    tree.removed = true
    return { removed: true, branch }
  }
  if (!['summary', 'diff', 'apply'].includes(action)) throw new Error('Unknown worktree action')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-index-'))
  try {
    // Use a disposable index so staged, unstaged and new files are visible together.
    const env = { GIT_INDEX_FILE: join(dir, 'index') }
    await git(path, ['read-tree', 'HEAD'], env)
    await git(path, ['add', '-A', '--', '.'], env)
    const diff = (flags: string[]) =>
      git(
        path,
        ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', ...flags, base, '--', ...(files ?? [])],
        env,
      )
    if (
      files !== undefined &&
      (!Array.isArray(files) ||
        !files.length ||
        files.some((f) => typeof f !== 'string' || !f || isAbsolute(f) || f.split('/').includes('..')))
    )
      throw new Error('Invalid file selection')
    const changed = (await diff(['--name-only', '-z'])).split('\0').filter(Boolean)
    const result: Changes = { files: changed, stat: (await diff(['--shortstat'])).trim(), branch, base }
    if (!changed.length) return result
    const patch = await diff(['--binary'])
    const file = join(dir, 'patch')
    await writeFile(file, patch, { mode: 0o600 })
    try {
      await git(repo, ['apply', '--check', file])
      result.conflicts = false
    } catch {
      result.conflicts = true
      result.issue = 'Patch does not apply cleanly. Inspect the worktree locally.'
    }
    if (action === 'diff') return { ...result, diff: patch.slice(0, 40000), truncated: patch.length > 40000 }
    if (action === 'apply') {
      if (confirm !== true || !files) throw new Error('Applying requires confirm:true and an explicit file list')
      if (changed.some((f) => !files.includes(f))) throw new Error('Select individual files, not directories')
      if (!result.conflicts) await git(repo, ['apply', file])
      result.applied = !result.conflicts
    }
    return result
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
