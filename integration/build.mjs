// Both local builds and pack:release check the same two strict TS projects.
// Only the server needs tsc emit. Vite bundles the client for DSH's loader.
import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const tsc = fileURLToPath(import.meta.resolve('typescript/bin/tsc'))
const compile = project => execFileSync(process.execPath, [tsc, '-p', project], {
  stdio: ['ignore', process.stderr, process.stderr],
})

compile('tsconfig.json')
await rm(new URL('../lib/', import.meta.url), { recursive: true, force: true })
compile('tsconfig.server.json')
await build({ logLevel: 'warn' })
