// Compare the desktop installation with the running loopback bridge. Never
// start DSH, change the user's profile, or log the endpoint or its token.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

const home = join(homedir(), '.dsh')
const root = join(home, 'profiles/desktop/node_modules/dsh-subagent-bridge')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const id = manifest.bridgeBuildId
if (!/^[a-f0-9]{12}$/.test(id) || !(await readFile(join(root, 'client.js'), 'utf8')).includes(id))
  throw new Error('Installed package is incomplete or missing its build ID')
console.log('Installed', manifest.version, id)
try {
  const { port, token } = JSON.parse(await readFile(join(home, 'bridge/endpoint.json'), 'utf8'))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9_-]{32,}$/.test(token)) throw Error()
  const res = await fetch('http://127.0.0.1:' + port + '/mcp', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
  })
  const info = (await res.json()).result?.serverInfo
  if (!res.ok || info?.name !== manifest.name) throw Error()
  console.log('Running', info.version, info.buildId ?? '(no build ID)')
  if (info.version !== manifest.version || info.buildId !== id) {
    console.error('Build mismatch. Quit and reopen DSH, then run npm run verify:install again.')
    process.exitCode = 2
  }
} catch {
  console.error('Cannot verify the running DSH bridge. Check the local MCP connection.')
  process.exitCode = 1
}
