/**
 * Client request-id idempotency.
 *
 * `dsh_task` and `dsh_spawn` accept an optional stable `request_id`. The bridge stores the
 * dispatch it performed under that key, together with a fingerprint of every argument that
 * changes what is dispatched. Repeating the same key with the same payload replays the first
 * response (or joins the turn that is still in flight); reusing it for a different payload is
 * refused instead of silently sending a second turn.
 *
 * The mapping is persisted beside the worker registry so a restarted Host still recognises
 * keys, and `dsh_abort` / `dsh_close` can mark an uncertain attempt as aborted to unlock an
 * explicit retry with the same key.
 *
 * @module @deepseek-ai/dsh-plugin-subagent-bridge/idempotency
 */

import { createHash } from 'node:crypto'
import { MAX_REQUEST_ID_CHARS } from './constants.js'

/**
 * Validate the caller-supplied idempotency key.
 * @param value - raw `request_id` argument.
 * @returns the trimmed key.
 */
export function normalizeRequestId(value) {
  if (typeof value !== 'string') throw new Error('request_id must be a string')
  const key = value.trim()
  if (key === '') throw new Error('request_id must be a non-empty string')
  if (key.length > MAX_REQUEST_ID_CHARS) {
    throw new Error(`request_id is too long (${String(key.length)} > ${String(MAX_REQUEST_ID_CHARS)} characters)`)
  }
  if (/[\u0000-\u001f\u007f]/.test(key)) throw new Error('request_id must not contain control characters')
  return key
}

/**
 * Fingerprint the arguments that decide what a dispatch does. `timeoutSeconds` and `retry`
 * are deliberately excluded: repeating a key with a different wait budget still refers to
 * the same accepted work, and `retry` is an explicit recovery action rather than a payload
 * change.
 * @param kind - `'task'` or `'spawn'`.
 * @param input - raw tool arguments.
 * @returns a stable digest used for conflict detection.
 */
export function requestFingerprint(kind, input) {
  const workspace = input?.workspace === true ? true : typeof input?.workspace === 'string' && input.workspace !== '' ? input.workspace : null
  const fields = [
    kind,
    kind === 'spawn' ? input?.taskName ?? null : input?.sessionId ?? null,
    kind === 'spawn' ? input?.message ?? null : input?.prompt ?? null,
    input?.cwd ?? null,
    input?.sessionId ?? null,
    input?.from ?? null,
    input?.forkTurns ?? null,
    input?.agentPreset ?? null,
    input?.model ?? null,
    input?.reasoningEffort ?? null,
    input?.mode ?? null,
    input?.team === true ? true : null,
    workspace,
  ]
  // Preserve fingerprints from 0.25 when no routing options are supplied.
  if (input?.type != null || input?.budget != null || input?.isolation != null)
    fields.push(input.type ?? null, input.budget ?? null, input.isolation ?? null)
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32)
}

/**
 * Copy a JSON-safe value so a cached response cannot be mutated by a caller.
 * @param value - JSON-serializable value.
 * @returns a deep copy.
 */
export function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

/**
 * Keep the request mapping bounded, dropping the oldest settled entries first. Entries
 * still dispatching are kept so an ambiguous attempt cannot be forgotten mid-flight.
 * @param state - bridge state carrying `requests`.
 * @param limit - maximum entries to retain.
 */
export function pruneRequestRecords(state, limit) {
  const records = [...(state.requests ?? new Map()).values()]
  if (records.length <= limit) return
  const droppable = records
    .filter((record) => record.status !== 'dispatching')
    .sort((left, right) => Number(left.updatedAt ?? 0) - Number(right.updatedAt ?? 0))
  for (const record of droppable.slice(0, records.length - limit)) state.requests.delete(record.requestId)
}
