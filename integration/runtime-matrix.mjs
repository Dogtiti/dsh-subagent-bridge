// Opt-in integration tests. Keep host dependency trees separate
// and out of the plugin package. No user profile or model account is used.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const sessionModules = ['error', 'session-store', 'session-data']
for (const [version, cordis, extra] of [
  ['0.2.1-rc.5', '~4.0.5', []],
  ['0.2.2-rc.5', '~4.1.0', ['error', 'util-values']],
  ['0.3.0-rc.1', '~4.2.0', sessionModules],
  ['0.3.0-rc.2', '~4.2.0', sessionModules],
  ['0.3.0-rc.3', '~4.2.0', sessionModules],
  ['0.3.0-rc.4', '~4.2.1', [...sessionModules, 'typert-protocol', 'user-questions', 'tools', 'tool-ask-user']],
  ['0.3.0-rc.5', '~4.2.1', [...sessionModules, 'typert-protocol', 'user-questions', 'tools', 'tool-ask-user']],
  ['0.4.0-rc.1', '~4.3.0', [...sessionModules, 'typert-protocol', 'user-questions', 'tools', 'tool-ask-user']],
]) {
  const modules = ['agent', 'session', 'llm', 'scope', ...extra]
  execFileSync(
    'npm',
    [
      'install',
      '--prefix',
      join('node_modules', 'dsh-' + version),
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--legacy-peer-deps',
      '--no-save',
      '--package-lock=false',
      ...modules.map((name) => '@deepseek-ai/dsh-' + name + '@' + version),
      '@deepseek-ai/cordis@' + cordis,
    ],
    { stdio: 'inherit' },
  )
  execFileSync(process.execPath, ['--test', 'integration/dsh-runtime.mjs'], {
    stdio: 'inherit',
    env: { ...process.env, DSH_VERSION: version },
  })
}
