import { useEffect, useState } from 'react'
import { useStudio } from '@/app/context'
import { priority } from '../agents'
import type { Scene } from '../../../../shared/collaboration.js'

// Compare only versions and status. No draft text, activity details or history on disk.
type Mark = { version: string; needs: boolean }
const last = new WeakMap<
  object,
  { scene: WeakRef<Scene>; workflowId?: string; marks: Map<string, Mark>; away: boolean }
>()

export function useReturn(space: Scene) {
  const { host } = useStudio()
  const [delta, set] = useState<{ keys: string[]; pending: number }>()
  useEffect(() => {
    const leave = () => {
      const snapshot = last.get(host)
      if (snapshot) snapshot.away = true
    }
    const visibility = () => {
      if (document.hidden) leave()
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      leave()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [host])
  useEffect(() => {
    const before = last.get(host)
    if (space.sample || document.hidden || before?.scene.deref() === space) return
    const marks = new Map<string, Mark>()
    const keys = []
    let pending = 0
    for (const a of space.agents) {
      if (!a.key) continue
      const lastSeq = a.activities?.reduce((n, r) => Math.max(n, r.end ?? r.seq), 0)
      const version = [
        a.status,
        a.attempt?.startedAt,
        a.attempt?.durationMs,
        a.attention?.questions?.join('\n'),
        lastSeq,
        a.attempt?.tokens,
        a.activity,
      ].join('/')
      const needs = priority(a) < 2
      const old = before?.marks.get(a.key)
      marks.set(a.key, { version, needs })
      if (old?.version !== version) {
        keys.push(a.key)
        if (needs && !old?.needs) pending++
      }
    }
    if (before?.away && before.workflowId === space.workflowId && keys.length) set({ keys, pending })
    last.set(host, { scene: new WeakRef(space), workflowId: space.workflowId, marks, away: false })
  }, [host, space])
  useEffect(() => {
    if (!delta) return
    const timer = setTimeout(() => set(undefined), 4800)
    return () => clearTimeout(timer)
  }, [delta])
  return { delta, returning: last.get(host)?.away, dismissNotice: delta && (() => set(undefined)) }
}
