import { useState } from 'react'
import { diagnostic, t, type Issue } from '../index'

// Resolve the current label during render, including errors already on screen
// when DSH changes language. Never retry a failed operation just to translate it.
export function useFailure() {
  const [value, set] = useState<Issue | 'requestFailed' | 'needDefaultExecutor'>()
  return [typeof value === 'string' ? t(value) : value && diagnostic(value), set] as const
}
