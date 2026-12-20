import type { Diagnostic } from './diagnostics.js'

// Only the panel projection crosses the bridge. Raw operation data stays on the server.
export type Activity = {
  seq: number
  end?: number
  kind: 'read' | 'edit' | 'search' | 'test'
  status: string
  file?: string
  runner?: string
}
export type Prompt = {
  instance: string
  operationId: string
  questions: {
    id: string
    question: string
    multiSelect?: boolean
    options?: { label: string; description?: string }[]
  }[]
}
export type Delivery = {
  observed: { agent: string; checks?: Agent['checks']; changes?: string[]; count?: number }[]
  report?: { verdict: string; task?: string; text: string; diagnostic?: Diagnostic }
  decision?: { verdict: string; task?: string; text: string }
}
export type Agent = {
  key?: string
  activities?: Activity[]
  prompt?: Prompt
  route?: string
  name?: string
  type?: string
  role?: string
  model?: string
  status: string
  activity?: string
  files?: string[]
  fileCount?: number
  dependsOn?: string[]
  checks?: { runner: string; status: string; passed?: number; total?: number }[]
  attempt?: { startedAt?: number; durationMs?: number; tokens?: number; sessionId?: string }
  attention?: { issue?: string; diagnostic?: Diagnostic; questions?: string[] }
}
export type SceneEvent = {
  id?: string
  at: number
  kind: string
  index?: number
  task?: string
  status?: string
  role?: string
  model?: string
  sessionId?: string
  checks?: Agent['checks']
  attempt?: Agent['attempt']
}
export type Scene = {
  delivery?: Delivery
  project?: string
  stage?: string
  workflowId?: string
  caller?: boolean
  batch?: boolean
  status: string
  agents: Agent[]
  events: SceneEvent[]
  sample?: boolean
}
