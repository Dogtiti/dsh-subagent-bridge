import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Reproduce the released installer independently of the code under test.
// The .txt fixture is the unmodified v1.1.0:src/codex-hook.js, never packaged.
export async function install110(home, settings, transform = source => source) {
  const source = await readFile(new URL('./codex-hook-1.1.0.js.txt', import.meta.url), 'utf8')
  const config = {
    endpointFile: settings.endpointFile,
    workersFile: settings.workersFile,
    defaultMode: settings.orchestrator.mode ?? 'auto',
  }
  const script = transform(source) + '\nawait main(' + JSON.stringify(config) + ')\n'
  const id = createHash('sha256').update(script).digest('hex')
  const folder = join(home, 'dsh-subagent-bridge')
  await mkdir(folder, { recursive: true })
  const path = join(folder, 'bridge-' + id + '.mjs')
  await writeFile(path, script, { mode: 0o600 })
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
  const command = quote(process.execPath) + ' ' + quote(path) + ' --dsh-bridge-hook-v1'
  const handler = statusMessage => ({ type: 'command', command, timeout: 5, statusMessage })
  const hooks = {
    UserPromptSubmit: [{ hooks: [handler('DSH · 读取编排策略')] }],
    PreToolUse: [{
      matcher: '^(Bash|apply_patch|Edit|Write|spawn_agent|Agent|mcp__.+__dsh_(spawn|task|dispatch|batch|followup))$',
      hooks: [handler('DSH · 检查执行方式')],
    }],
  }
  await writeFile(join(home, 'hooks.json'), JSON.stringify({ hooks }, null, 2) + '\n', { mode: 0o600 })
  return { path, script, folder, command }
}
