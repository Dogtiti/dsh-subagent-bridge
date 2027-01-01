// Structural contracts for the subset of DSH 0.2 / 0.3 / 0.4 services used here.
// The host owns all implementations. Optional services are feature-detected.
import type { Model, Usage } from './types.js'

export type Question = {
  id: string
  question: string
  detail?: string
  header?: string
  multiSelect?: boolean
  options?: { label: string; description?: string }[]
}
type Source = { kind?: string; rpcId?: string; speaker?: { role?: string } }
export type HostEvent = {
  seq: number
  type: string
  data: {
    source?: Source
    requestId?: string
    turn?: number
    step?: number
    provider?: string
    model?: string
    usage?: Usage
    header?: { config?: Model }
    reason?: { kind?: string; error?: { code?: string } }
    message?: {
      content?: { type: string; text?: string }[]
      source?: Source
      isError?: boolean
      toolCallId?: string
    }
    name?: string
    callId?: string
    rootCallId?: string
    parentCallId?: string
    subCallId?: string
    isError?: boolean
    content?: { type: string; text?: string }[]
    arguments?: string | { command?: string; run_in_background?: boolean }
    meta?: { exitCode?: number }
    exitCode?: number
    error?: unknown
  }
}
export type Session = { id: string; seq: number; snapshotEvents(): HostEvent[] }
type SessionItem = { sessionId: string; title?: string; cwd?: string; running: boolean; blank?: boolean; updatedAt?: number }
// 0.4 moved the directory from the workspace to its default environment.
export type Workspace = { id: string; title: string; path?: string; defaultEnvironmentId?: string; attachSession?(id: string): Promise<void> }
type LocalTools = { restrict(options: { allow?: string[]; deny?: string[] }): () => void; getAll(agent: Agent): { name: string }[] }
export type QuestionRequest = { agent?: Agent; questions: (Question & { intent?: unknown })[]; signal?: AbortSignal }
export type ApprovalRequest = { agent?: Agent; toolName: string; reason?: string; callId?: string; signal?: AbortSignal }
export type Agent = {
  id: string
  status: string
  ctx?: {
    get?(key: 'tools'): LocalTools | undefined
    tools?: LocalTools
    on(
      event: 'approval/request',
      listener: (request: ApprovalRequest, next: () => unknown) => unknown,
      options?: { prepend: boolean },
    ): () => void
    on(
      event: 'user-questions/request',
      listener: (request: QuestionRequest, next: () => unknown) => unknown,
      options?: { prepend: boolean },
    ): () => void
  }
  model?: { current?(): Model; select?(choice: Model): Promise<void> }
}
export type Services = {
  agents: { get(id: string): Agent | undefined }
  sessions: { get(id: string): Session | undefined }
  sessionTitle: { get(session: Session): { title?: string } | undefined }
  agentTeams: { setEnabled(agent: Agent, enabled: boolean): Promise<void> }
  userQuestions: {
    answer(agent: Agent, callId: string, response: object): boolean
    continued?(agent: Agent): { callId: string }[]
  }
  agentDefaultModel: { currentSelection?(): Model; saveSelection?: unknown }
  workspaceRegistry: {
    environments?: { mainDirectory(id: string): string }
    list?(): Workspace[]
    archiveSession?(id: string): Promise<void>
    resolveByPath?(path: string): Promise<Workspace | undefined>
    create?(path: string, title?: string): Promise<Workspace>
  }
  sessionQuery: {
    observeSession(id: string, options: { projectionMode: 'none'; signal: AbortSignal }): Promise<{
      cursor: number
      events?: HostEvent[]
      data?: { readEvents(start: number, end: number): Promise<HostEvent[]> }
      [Symbol.dispose]?(): void
    }>
  }
  sessionController: {
    list(query: object, signal?: AbortSignal): Promise<SessionItem[] | { items: SessionItem[] }>
    create(options: { cwd?: string; agentPreset?: string }): Promise<{ sessionId: string }>
    fork(options: { sessionId: string }): Promise<{ sessionId: string }>
    prompt(options: { sessionId: string; requestId: string; mode: string; content: { type: string; text: string }[] }, signal?: AbortSignal): Promise<{ accepted: boolean }>
    cancel?(options: { sessionId: string }): Promise<{ accepted: boolean }>
    resolveAgent?(id: string): Promise<{ agent: Agent }>
    selectModel?(options: { sessionId: string } & Model): Promise<{ selected?: Model }>
    agents?: {
      selectForNextRequest?(agent: Agent, selection: Model): Promise<void>
      serializeImageAdmission?(agent: Agent, select: () => Promise<Model>): Promise<Model>
    }
  }
  llm: {
    listProviders?(): { id: string }[]
    listModels(provider: string): Promise<{ id: string }[]>
    isModelInCatalog?(provider: string, model: string): Promise<boolean>
    resolveCallConfig?(selected: Model): Promise<Model>
  }
}
export type Admit = (request: { headers: { host: string; cookie: string } }) =>
  { peer?: { principal?: { kind?: string } } } | undefined
export interface Host {
  get<K extends keyof Services>(key: K): Services[K] | undefined
  on(event: 'session/event', listener: (session: Session, event: HostEvent) => void): () => void
  effect(setup: () => () => void | Promise<void>, label?: string): void
  inject(deps: string[], setup: (ctx: Host) => void): void
  logger?: { info?(message: string): void; warn?(message: string): void }
  connection: {
    admit: Admit
    fetch: { register(route: { path: string; fetch(request: Request): Promise<Response> }): () => void }
  }
}
