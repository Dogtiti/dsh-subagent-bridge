import { useEffect, useState } from 'react'
import { useStudio } from '@/app/context'
import { call } from '@/services/runtime'
import type { Scene, Prompt } from '../../../../shared/collaboration.js'

export type Choice = { selected: string[]; custom?: string }
type Draft = { values: Choice[]; state?: 'sending' | 'sent' | 'error' }
const identity = (p: Prompt) => p.operationId + '/' + p.instance

// Drafts belong to a question, not to either view. Never persist answers.
export function useReplies(scene: Scene) {
  const { host } = useStudio()
  const [drafts, set] = useState<Record<string, Draft>>({})
  useEffect(() => {
    const live = scene.agents.flatMap((a) => (a.prompt ? [identity(a.prompt)] : []))
    set((old) =>
      Object.keys(old).some((k) => !live.includes(k))
        ? Object.fromEntries(Object.entries(old).filter(([k]) => live.includes(k)))
        : old,
    )
  }, [scene])
  return (prompt: Prompt) => {
    const key = identity(prompt)
    const { questions, instance, operationId } = prompt
    const { values, state } = drafts[key] ?? { values: questions.map(() => ({ selected: [] })) }
    const busy = state === 'sending' || state === 'sent'
    function update(next: Draft) {
      set((old) => ({ ...old, [key]: next }))
    }
    async function send() {
      update({ values, state: 'sending' })
      try {
        const result = await call<{ answered: boolean }>(
          'answer',
          {
            workflowId: scene.workflowId,
            instance,
            operationId,
            answers: values.map(({ selected, custom }, i) => ({
              id: questions[i].id,
              selected,
              ...(custom?.trim() && { custom: custom.trim() }),
            })),
          },
          host.signal,
        )
        update({ values, state: result.answered ? 'sent' : 'error' })
      } catch {
        update({ values, state: 'error' })
      }
      host.refresh()
    }
    return { key, questions, values, state, busy, update, send }
  }
}

export type Actions = {
  scene: Scene
  reply: ReturnType<typeof useReplies>
  inspect: (index: number, preview?: boolean) => void
}
