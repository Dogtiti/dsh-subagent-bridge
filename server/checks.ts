import type { Check } from './types.js'
import type { HostEvent } from './host.js'
// Keep the runner and exit status only. Commands and output can include secrets.
const runners =
  /^(?:(?:npm|yarn|pnpm|bun) (?:run )?(?:test|lint|typecheck|check|build)(?::[a-zA-Z0-9_-]+)?|node --test|go test|cargo test|(?:python3? -m )?(?:pytest|unittest)|(?:npx )?(?:jest|vitest|playwright test)|make (?:test|check)|dotnet test|mvn test)(?=\s|$)/

export function checkRunner(command: string) {
  if (!/[\x00-\x1f;&|\x60$<>]/.test(command)) return command.match(runners)?.[0]
}

// DSH spill-policy appends a storage notice after the Bash exit marker.
// Only the retained tail can describe the final status and test counts.
const spillNotice = /^\((?:Omitted \d+ bytes\.|More bytes were omitted\.)?(?: Omitted \d+ images\.)? Full formatted result stored at: /
const gap = '\n\n[...]\n\n'

function bashOutput(text: unknown) {
  if (typeof text !== 'string') return ''
  const output = text.trimEnd()
  if (!output.endsWith(')')) return output
  const normalized = output.replaceAll('\r\n', '\n')
  const separator = normalized.lastIndexOf('\n\n(')
  if (!spillNotice.test(normalized.slice(separator < 0 ? 0 : separator + 2))) return output
  if (separator < 0) return ''
  const body = normalized.slice(0, separator)
  const split = body.lastIndexOf(gap)
  if (split < 0) return body.trimEnd()
  const tail = body.slice(split + gap.length)
  // A tiny retention budget can leave only the end of a status marker.
  // Require a line boundary or a complete marker before inferring success.
  if (!tail.includes('\n') && !tail.startsWith('[')) return ''
  return tail.trimEnd()
}

export function observeCheck(calls: Map<string,Check>, event: HostEvent, unverified?: Set<string>) {
  const data = event.data
  if (event.type === 'tool/call' && data?.name === 'bash' && data.callId) {
    let args = data.arguments
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch {
        return
      }
    }
    if (!args || typeof args === 'string') return
    const command = typeof args.command === 'string' && args.command.trim()
    if (!command) return
    // Even without a declared contract, a recognized runner behind a pipe
    // cannot be credited. A subsequent direct run may resolve this warning.
    // This prefix is only a comparison key. Never execute it or persist it.
    if (unverified && runners.test(command) && (args.run_in_background || /[|<>]/.test(command))) {
      const prefix = command.split(/\s+\d*(?:>>?|<|\|)|[|<>]/, 1)[0].trim()
      unverified.add(prefix)
    }
    if (args.run_in_background) return
    const runner = checkRunner(command)
    if (runner) {
      // Keep the command in an ephemeral comparison key only. A different
      // command with the same runner must not mask a failing suite.
      const check = { runner: runner.split(':')[0], status: 'unknown', source: 'bash' }
      // A parallel invocation started before the first failure isn't a retry.
      let previous
      for (const entry of calls.values()) if (entry.command === command) previous = entry
      Object.defineProperties(check, {
        command: { value: command },
        afterFailure: { value: previous?.status === 'failed' },
        program: { value: data.subCallId && data.rootCallId },
      })
      calls.set(data.callId, check)
    }
  }
  if (event.type !== 'tool/result') return
  const message = data?.message
  const id = message?.toolCallId ?? data?.callId
  if (!id) return
  const check = calls.get(id)
  if (!check || check.status !== 'unknown') return
  const last = bashOutput(message?.content?.at?.(-1)?.text)
  if (check.runner === 'node --test') {
    const counts: Record<string, number> = {}
    for (const match of last.matchAll(/^(?:#|ℹ) (tests|pass|fail|skipped|cancelled|todo) (\d+)\s*$/gm))
      counts[match[1]] = Number(match[2])
    if (Number.isSafeInteger(counts.tests) && Number.isSafeInteger(counts.pass) && Number.isSafeInteger(counts.fail))
      check.counts = counts
  }
  const marker = last.match(/\[exit code: ([^\]\r\n]*)\]$/)?.[1]
  const exit = data.meta?.exitCode ?? data.exitCode ?? (marker && /^\d+$/.test(marker) ? marker : undefined)
  if (exit != null && Number.isInteger(Number(exit))) check.exitCode = Number(exit)
  if (message?.isError || data.error || check.counts?.fail || check.counts?.cancelled || /\[(?:killed by signal:|timed out after|stopped:)/.test(last))
    check.status = 'failed'
  else if (check.exitCode != null) check.status = check.exitCode === 0 ? 'passed' : 'failed'
  else if (marker === 'null') check.status = 'failed'
  // DSH foreground bash appends a marker only for a nonzero exit or interruption.
  else if (
    last && marker === undefined &&
    !/\[(?:still running|background job|running in background)/i.test(last) &&
    !Object.hasOwn(data.meta ?? {}, 'exitCode')
  )
    check.status = 'passed'
  if (check.status === 'failed' && check.afterFailure) return true
  if (check.status === 'failed' && check.program) {
    // Bash is exclusive within run_code, but DSH can persist a long result
    // after later calls. Check both neighbors in dispatch order on arrival.
    const series = [...calls.values()].filter(c => c.program === check.program && c.command === check.command)
    const i = series.indexOf(check)
    if (series[i - 1]?.status === 'failed' || series[i + 1]?.status === 'failed') return true
    if (series.slice(i + 1).some(c => c.status === 'passed')) check.retried = true
  }
  if (check.status === 'passed') {
    if (check.command) unverified?.delete(check.command)
    for (const prior of calls.values()) {
      if (prior === check) break
      if (prior.command === check.command && prior.status === 'failed') prior.retried = true
    }
  }
}
