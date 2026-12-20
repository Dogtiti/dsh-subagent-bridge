import type { Settings } from './types.js'
import { ASSUMPTION_POLICY } from './constants.js'

export function withAssumptionPolicy(settings: Settings, message: string) {
  if (settings.assumeDefaults !== true) return message
  if (message.includes('ask_user_question')) return message
  const custom = typeof settings.assumptionPolicy === 'string' ? settings.assumptionPolicy.trim() : ''
  const policy = custom === '' ? ASSUMPTION_POLICY : custom
  /* Full-width brackets only when the text itself is Chinese. */
  const brackets = /[\u3400-\u9fff]/.test(policy) ? ['（', '）'] : ['(', ')']
  return `${message}\n\n${brackets[0]}${policy}${brackets[1]}`
}

// A workflow has a live caller. Escalate uncertainties before a turn ends so
// that the caller can supply the answer without spending a revision.
export function workflowInstructions(settings: Settings, message: string) {
  const custom = typeof settings.assumptionPolicy === 'string' ? settings.assumptionPolicy.trim() : ''
  return [
    message,
    settings.assumeDefaults && (custom || ASSUMPTION_POLICY),
    'For unresolved cross-task decisions or user choices, use ask_user_question with concise options for the calling agent. Never use it to bypass host approvals. If unavailable, report BLOCKED: with the missing decision. Do not repeat a resolved question.',
  ].filter(Boolean).join('\n')
}
