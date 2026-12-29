// Persistent records must also describe old snapshots with missing optional fields.
import type { ScopeWarning } from '../shared/collaboration.js'
import type { Diagnostic } from '../shared/diagnostics.js'
import type { HostEvent, Question } from './host.js'
import type { panelEvents } from './panel-events.js'

export type Settings = typeof import('./settings.js').DEFAULTS
export type Usage = Record<string, number>
export type Model = { provider: string; model: string; reasoningEffort?: string }
export type Candidate = { model: string; reasoningEffort?: string }
export type Choice = string | Candidate
type RouteOptionsBase = { fallback?: Choice[]; strategy?: string }
export type Route = string | Choice[] | ((Candidate | { pool: Choice[] }) & RouteOptionsBase)
export type Profile = {
  mode?: string
  planner?: Choice
  executor?: Route
  routes?: Record<string, Route>
  concurrency?: number
  maxRevisions?: number
  independentReview?: boolean
  compactTools?: boolean
  escalate?: boolean
}
export type RouteOptions = {
  type?: string
  model?: string
  reasoningEffort?: string
  remaining?: Candidate[]
}
export type Retry = { remaining: Candidate[]; retryOf: string }
export type Check = {
  runner: string
  status: string
  source: string
  counts?: Record<string, number>
  exitCode?: number
  command?: string
  reviewCheck?: number
  taskCheck?: number
  afterFailure?: boolean
  retried?: boolean
}
export type Worktree = { path: string; repo: string; branch: string; base: string; removed?: boolean }
export type Changes = {
  branch: string
  base?: string
  files?: string[]
  stat?: string
  removed?: boolean
  checks?: Check[]
  conflicts?: boolean
  issue?: string
  diff?: string
  truncated?: boolean
  applied?: boolean
}
export type TreeAction = { action?: string; files?: string[]; confirm?: boolean }
export type Target = { worker?: string; operationId?: string; timeoutMs?: number; signal?: AbortSignal }
export type Outcome = { completed: string; errored?: never } | { errored: string; completed?: never }
export type Worker = {
  taskName: string
  sessionId: string
  root?: string
  status: string
  createdAt: number
  updatedAt: number
  countsTowardLimit?: boolean
  createdByBridge?: boolean
  handedOff?: boolean
  workflowId?: string
  operationId?: string
  requestId?: string
  dispatchState?: string
  dispatchError?: string
  worktree?: Worktree
  outcome?: Outcome
}
export type Receipt = {
  operationId?: string
  model?: Model
  status: string
  endedAt?: number
  errorCode?: string
  skippedModels?: string[]
  cost?: number | null
}
export type OperationInput = {
  sessionId: string
  requestId: string
  mode: string
  kind: string
  seqStart: number
  status: string
  taskName: string
  type: string
  root?: string
}
export type ToolScope = { available: number; selected: number } | { unsupported: true; reason?: ScopeWarning }
export interface Operation extends OperationInput, Receipt {
  client?: import('./idempotency.js').ClientRequest
  toolCalls?: number
  turns?: number
  operationId: string
  startedAt: number
  workflowId?: string
  seqEnd?: number
  readFrom?: number
  endCursor?: number
  chargeUntil?: number
  durationMs?: number
  lastActivityAt?: number
  activities?: import('../shared/collaboration.js').Activity[]
  logs?: { seq: number; event: string; label: string; step?: number }[]
  selectedModel?: Model
  queued?: boolean
  busyAtDispatch?: boolean
  retryOf?: string
  nextOperationId?: string
  remaining?: Candidate[]
  retryable?: boolean
  fallbackError?: string
  steers?: { id: string; after: number }[]
  wasUncertain?: boolean
  handedOff?: boolean
  cancelRequested?: boolean
  checks?: Check[]
  checkLimit?: boolean
  checkStopRequested?: boolean
  failedChecks?: boolean
  unverifiedChecks?: number
  factReads?: number[]
  factLines?: FactLines
  toolScope?: ToolScope
  budget?: number
  budgetExceeded?: boolean
  estimatedCost?: number | null
  currency?: string
  usage?: Usage
  text?: string
  truncated?: boolean
  worktree?: Worktree
}

export type TaskSpec = {
  name: string
  requiredChecks?: ReviewCheck[]
  type?: string
  message: string
  model?: string
  reasoningEffort?: string
  files?: string[]
  acceptance?: string
  isolation?: string
  dependsOn?: string[]
}
export interface Job extends Partial<TaskSpec> {
  name: string
  status: string
  attempts: number
  worker?: string
  operationId?: string
  error?: string
  diagnostic?: Diagnostic
  retry?: Retry
  retryAt?: number
  repairFor?: string
  recheck?: boolean
  failures?: number
  escalated?: boolean
  correction?: string
  history?: Receipt[]
  modelUsed?: Model
  worktree?: Worktree
  text?: string
  limited?: boolean
  skippedModels?: string[]
  toolScope?: ToolScope
  changes?: Changes
  changesWarning?: string
  checks?: Check[]
  pendingQuestion?: { callId: string; questions: Question[]; worker: string; workflowId: string; operationId: string; instance: string }
}
export type Task = Job & { message: string; acceptance: string; dependsOn: string[] }
export type Review = {
  at: number
  role: string
  verdict: string
  feedback: string
  task?: string
  operationId?: string
  revision: number
  correction?: { kind: 'format' | 'evidence'; sameSession: boolean; newOperation: boolean; toolCalls?: number }
}
export type ReviewCheck = { command: string; minPassed?: number }
export type ReviewFact = { path: string; question: string; expected: boolean; task?: string }
export type FactLines = [number, number][][]
export type Workflow = {
  reviewChecks?: ReviewCheck[]
  reviewFacts?: ReviewFact[]
  evidence?: import('./evidence.js').Evidence
  client?: { key: string; fingerprint: string }
  id: string
  createdAt: number
  goal: string
  cwd?: string
  leaseRoot?: string
  planner: Choice
  orchestrated: boolean
  tasks: Task[]
  control?: Job
  concurrency: number
  retries: number
  revisions: number
  maxRevisions: number
  independentReview?: boolean
  compactTools: boolean
  escalate: boolean
  stage: string
  status: string
  budget?: number
  spent: number
  currency: string
  unpriced?: number
  budgetExceeded?: boolean
  reviews: Review[]
  autoClose: boolean
  isolation?: string
  workspace: boolean | string
  review?: string
  error?: string
  diagnostic?: Diagnostic
  blocker?: string
  waitingReceipt?: boolean
  rerunOf?: string
  rerunId?: string
}
export interface Waiter {
  instance: string
  operationId: string
  questions: Question[]
  settle(answer: unknown): void
  fail(error: Error): void
  cleanup(): void
}

// Per-plugin state. Event listeners and live handles are never persisted.
export interface State {
  replayHits?: number
  compactReads?: { count: number; fullBytes: number; sentBytes: number }
  dispatched: Set<string>
  owned: Set<string>
  baseline: Map<string, number>
  readFloor: Map<string, number>
  operations: Map<string, Operation>
  workflows: Map<string, Workflow>
  pendingDispatch: Set<string>
  workers: Map<string, Worker>
  recent: number[]
  openQuestions: Map<string, Waiter>
  questionAnswerers: Map<string, () => void>
  reserved: Map<string, string>
  preferences?: Record<string, Profile>
  daily?: Record<string, number>
  dailyUnpriced?: Record<string, number>
  cursors?: Record<string, number>
  lastCodexHookAt?: number
  disposed?: boolean
  saving?: Promise<void>
  saves?: number
  registryError?: string
  persistenceError?: string
  onPersistenceError?: (message: string) => void
  scopedTools?: Map<string, () => void>
  panelEvents?: ReturnType<typeof panelEvents>
  heads?: Map<string, number>
  earlyEnds?: WeakMap<Operation, HostEvent>
  coldReads?: WeakMap<Operation, number>
  settled?: (op: Operation) => void
  reconcile?: () => Promise<void>
  cancel?: (args: Target) => Promise<unknown>
}
