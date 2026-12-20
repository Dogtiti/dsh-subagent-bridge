import { readFileSync } from 'node:fs'

function manifest() {
  try {
    return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  } catch {
    return {}
  }
}

export const PACKAGE_VERSION = manifest().version ?? '0.0.0'
export const BUILD_ID = 'bridge-source'

export function buildInfo() {
  const installedBuildId = manifest().bridgeBuildId ?? 'bridge-source'
  return { buildId: BUILD_ID, installedBuildId, restartRequired: BUILD_ID !== installedBuildId }
}

/** MCP protocol revisions this server understands, newest first. */

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

/** Largest JSON-RPC body accepted on the bridge endpoint. */

export const MAX_BODY_BYTES = 1024 * 1024

/** Longest a single tool call may block: the MCP client gives up at 300s. */

export const MAX_BLOCKING_SECONDS = 240

/** Worker records kept on disk; the oldest closed ones drop off first. */

export const MAX_PERSISTED_WORKERS = 200

/** Largest result body returned from one session read. */

export const MAX_RESULT_CHARS = 20000

/** Longest single long-poll wait, so an MCP client's own timeout stays in charge. */

export const MAX_WAIT_SECONDS = 55

export const ASSUMPTION_POLICY =
  'For reversible implementation details within scope, pick the most reasonable default, note the assumption briefly and do not call ask_user_question. Never guess a product rule, change a shared contract, assume permission or take irreversible action. Raise such decisions with the calling agent before proceeding.'

/**
 * Attach the standing instruction when the deployment wants it.
 * @param settings - resolved settings.
 * @param message - caller-supplied text.
 * @returns the text to deliver.
 */
