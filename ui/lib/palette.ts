import type { CSSProperties } from 'react'

export const colors = ['#15b397', '#9369eb', '#ed9c43', '#499fea', '#df708f', '#549c69']
export const ink = (color: string) => ({ '--tone': color }) as CSSProperties
export function tone(state: string) {
  if (['blocked', 'failed', 'uncertain', 'errored', 'rejected', 'revise', 'suggest'].includes(state))
    return '#ed636a'
  if (['awaiting_review', 'waiting', 'paused'].includes(state)) return '#e8a035'
  if (['running', 'accepted', 'dispatching', 'queued'].includes(state)) return '#518df3'
  if (state === 'completed') return '#1aaf79'
  return '#9198a3'
}
