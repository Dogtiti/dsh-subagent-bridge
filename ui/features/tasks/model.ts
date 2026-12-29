import type { ScopeWarning } from '../../../shared/collaboration.js'
import type { Target } from '@/app/context'
import { t, type Issue } from '@/i18n'

export type Task = Target & Issue & {
  waitingKey?: string
  goal?: string
  title?: string
  task_name?: string
  root: string
  models: string[]
  status: string
  lane: string
  stage?: string
  createdAt: number
  completedAt?: number
  done?: number
  total?: number
  agents?: { name: string; status: string }[]
  review?: { verdict: string; feedback?: string }
  budgetExceeded?: boolean
}
export type Detail = Task & {
  evidence?: {
    repo: string
    pr: number
    head: string
    ci: 'success' | 'failure' | 'pending' | 'cancelled' | 'unknown'
    stale: boolean
    observedAt: number
    pullUrl: string
    commitUrl: string
    runUrl?: string
  }
  questions: string[]
  conversations: { name: string; sessionId: string }[]
  result?: string
  canCancel?: boolean
  canResume?: boolean
  reparseOperationId?: string
  canRetryReview?: boolean
  scopeWarnings?: ScopeWarning[]
  canRerun?: boolean
  rerunOf?: string
  rerunId?: string
}
export type Board = { workers: Task[]; workflows: Task[] }
export const title = (task: Task) => task.goal || task.title || task.task_name || t('directTask')
export function detailHeading(task: Task) {
  const text = task.title?.trim() || title(task).trim()
  // Keep dots in file names and versions. The full goal remains available below.
  const first = text.split(/[\r\n]|[。！？](?=.)|[.!?](?=\s)/, 1)[0].trim() || text
  return first.replace(/^(.{32}).+/u, '$1…')
}
export const id = (task: Task) => task.workflowId || task.operationId
export const history = (x: Task) => ['completed', 'cancelled'].includes(x.lane)
export const attention = (x: Task) => ['blocked', 'awaiting_review'].includes(x.lane)
export const filters = ['allTasks', 'running', 'actionNeeded', 'completed']
