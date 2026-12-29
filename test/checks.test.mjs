import test from 'node:test'
import assert from 'node:assert/strict'
import { observeCheck } from '../lib/server/checks.js'

const notice = '(Omitted 80000 bytes. Full formatted result stored at: /private/log. Read for details.)'
const gap = '\n\n[...]\n\n'
const preview = tail => 'earlier output' + gap + tail + '\n\n' + notice

function check(text, meta) {
  const calls = new Map()
  const callId = 'check'
  observeCheck(calls, { type: 'tool/call', data: { name: 'bash', callId, arguments: { command: 'node --test' } } })
  observeCheck(calls, { type: 'tool/result', data: { callId, meta, message: { content: [{ type: 'text', text }] } } })
  return calls.get(callId)
}

test('only the final Bash status before a storage notice determines the exit code', () => {
  const log = preview('example\n[exit code: 9]\n# tests 2\n# pass 2\n# fail 0')
  assert.equal(check(log).status, 'passed')
  assert.equal(check('example\n[exit code: 9]\n\n(ordinary output)').status, 'passed')
  const failure = check(preview('failed\n[exit code: 17]').replaceAll('\n', '\r\n'))
  assert.equal(failure.status, 'failed')
  assert.equal(failure.exitCode, 17)
  assert.equal(check(preview('output\n[timed out after 10ms]')).status, 'failed')
  assert.equal(check(preview('s]\n[exit code: null]')).status, 'failed')
  assert.equal(check(preview('output\n[exit code: invalid]')).status, 'unknown')
  assert.equal(check(preview('output\n[still running after 10ms]')).status, 'unknown')
})

test('partial spill previews cannot supply a missing status or splice two test summaries', () => {
  for (const text of [notice, preview(''), preview('code: 1]')]) assert.equal(check(text).status, 'unknown')
  assert.equal(check(notice, { exitCode: 1 }).status, 'failed')
  assert.equal(check(notice, { exitCode: 0 }).status, 'passed')
  const split = '# tests 77\n# pass 77' + gap + 'later\n# fail 0\n\n' + notice
  assert.equal(check(split).counts, undefined)
  assert.deepEqual(check(preview('# tests 2\n# pass 2\n# fail 0')).counts, { tests: 2, pass: 2, fail: 0 })
})
