import { BridgeError } from './diagnostics.js'
import type { Operation, ReviewFact } from './types.js'

// The receipt contracts have no nested objects. Reject duplicate keys,
// including escaped spellings, before accepting JSON.parse's last value.
export function receiptObject(raw: string, code: 'reviewFormat' | 'taskFact') {
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw new BridgeError(code)
  }
  const fields = raw.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter(token => token === ':')
  if (!value || typeof value !== 'object' || Array.isArray(value) || fields?.length !== Object.keys(value).length)
    throw new BridgeError(code)
  return value as Record<string, unknown>
}

// One representation for successful fact findings. Neither participant
// supplies a second, potentially contradictory narrative or a source path.
export function factProof(value: Record<string, unknown>, facts: ReviewFact[], reviewer: boolean) {
  const error = new BridgeError(reviewer ? 'reviewFact' : 'taskFact')
  const answers = value.facts
  if (Object.keys(value).length !== (reviewer ? 3 : 2) || (reviewer && value.accept !== true) ||
      !Array.isArray(answers) || answers.length !== facts.length ||
      !Array.isArray(value.lines) || value.lines.length !== facts.length) throw error
  const lines: number[] = value.lines
  const evidence = facts.map(({ question, expected, path }, i) => {
    if (answers[i] !== expected) throw error
    if (!Number.isSafeInteger(lines[i]) || lines[i] < 1)
      throw new BridgeError(reviewer ? 'reviewCitation' : 'taskFact')
    return '- ' + question + ' → ' + String(answers[i]) + ' · `' + path + ':' + lines[i] + '`'
  }).join('\n')
  return { lines, evidence }
}

export function citedLinesObserved(lines: number[], turns: Operation[]) {
  return lines.every((line, i) => turns.some(turn =>
    turn.factLines?.[i]?.some(([start, end]) => line >= start && line <= end)))
}
