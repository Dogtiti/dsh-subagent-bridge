import { MAX_WAIT_SECONDS } from './constants.js'

type Properties = Record<string, object>
type Tool = {
  name: string
  description: string
  inputSchema: { type: string; properties: Properties; required?: string[]; additionalProperties: boolean }
}

export const TOOLS: Tool[] = [
  {
    name: 'dsh_task',
    description:
      'Run a standalone DSH subagent only on explicit DSH requests in auto or off mode. Generic subagent requests do not select this tool. Wait for the finished answer: the bridge opens a fresh DSH session in `cwd`, delivers the task, blocks up to 240 seconds, and returns the answer. A result with status "timeout" and running:true means the worker is STILL WORKING: keep the turn open and call only dsh_wait with the original session id (never redispatch) until it is no longer running. Never pass a timeout above 240 seconds — the MCP client aborts tool calls after 300. The prompt is delivered verbatim as an ordinary user message in that session, so write it as a work order for a colleague: do not mention your own tools, skills, or role framing — the worker has no such skill and will only waste a turn looking for it.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Self-contained task for the DSH worker, including acceptance criteria.' },
        cwd: { type: 'string', description: 'Working directory the worker runs in. Defaults to the DSH default directory.' },
        sessionId: {
          type: 'string',
          description: 'Continue an idle worker created by this Bridge.',
        },
        agentPreset: { type: 'string', description: 'Agent preset for a new session.' },
        model: {
          type: 'string',
          description:
            'Model to run this worker on, as "provider/model" (for example "zai-coding-cn/glm-5.3"). A bare model id keeps the current default provider. Omit to use whatever the session already uses.',
        },
        workspace: {
          type: ['boolean', 'string'],
          description:
            'Grouping for the new session. true creates a DSH project (workspace) for `cwd`, titled after its last path segment, when none owns that directory yet; a string uses that title instead. Omit (or false) to only reuse an existing project, leaving the session ungrouped when the directory has none.',
        },
        mode: {
          type: 'string',
          enum: ['queue', 'steer'],
          description:
            'An existing busy session requires "steer". For queued delivery use dsh_followup.',
        },

        reasoningEffort: {
          type: 'string',
          description: 'Reasoning level for `model`, if that model offers levels (low, medium, high, max...).',
        },
        team: {
          type: 'boolean',
          description:
            'Enable DSH Team mode for this worker before its first message, so it gets the shared task board and teammate tools. Requires a Host that composes @deepseek-ai/dsh-agent-team. Omit for the Host default (Team off).',
        },
        timeoutSeconds: { type: 'number', description: 'How long to wait for the turn to finish. Default and maximum 240.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_spawn',
    description:
      'Start a worker and return immediately with its task_name, so several workers can run in parallel. This tool does NOT wait and the result is never pushed back, so you must collect it in this same turn with dsh_wait (each call blocks up to 240 seconds; repeat until every target is no longer "running") before you end the turn. Use fork_turns "all" with `from` to start the worker from a copy of a session created by this Bridge.',
    inputSchema: {
      type: 'object',
      properties: {
        task_name: { type: 'string', description: 'Lowercase letters, digits, and underscores.' },
        message: { type: 'string', description: 'Self-contained work order for the worker.' },
        fork_turns: {
          type: 'string',
          enum: ['none', 'all'],
          description: 'none starts empty (default); all forks the session named by `from`.',
        },
        from: { type: 'string', description: 'Session id to fork when fork_turns is "all".' },
        cwd: { type: 'string', description: 'Working directory for a fresh worker.' },
        agentPreset: { type: 'string', description: 'Agent preset for a fresh worker.' },
        team: {
          type: 'boolean',
          description:
            'Enable DSH Team mode for this worker before its first message, so it gets the shared task board and teammate tools. Requires a Host that composes @deepseek-ai/dsh-agent-team. Omit for the Host default (Team off).',
        },
        model: {
          type: 'string',
          description:
            'Model for this worker, as "provider/model" (for example "opencode-go/deepseek-v4.1-flash"). A bare model id keeps the current default provider.',
        },
        workspace: {
          type: ['boolean', 'string'],
          description:
            'Grouping for the new worker. true creates a DSH project (workspace) for `cwd` when none owns it; a string uses that title. Omit to only reuse an existing project.',
        },
        mode: {
          type: 'string',
          enum: ['queue', 'steer'],
          description:
            'How a busy session receives this: "queue" (default) waits for the running turn to finish, "steer" inserts the message into that turn so the model sees it at the next step.',
        },

        reasoningEffort: { type: 'string', description: 'Reasoning level for `model`, when that model offers levels.' },
      },
      required: ['task_name', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_followup',
    description:
      'Give an existing worker another task and trigger a turn. The worker keeps its own conversation, so this is cheaper than spawning a new one.',
    inputSchema: {
      type: 'object',
      properties: {
        worker: { type: 'string', description: 'task_name from dsh_spawn, or a session id.' },
        message: { type: 'string', description: 'Follow-up work order.' },
        model: {
          type: 'string',
          description: 'Switch this worker to another model before the turn, as "provider/model". Omit to keep its current one.',
        },
        reasoningEffort: { type: 'string', description: 'Reasoning level for `model`, when that model offers levels.' },
        mode: {
          type: 'string',
          enum: ['queue', 'steer'],
          description:
            'How a busy session receives this: "queue" (default) waits for the running turn to finish, "steer" inserts the message into that turn so the model sees it at the next step.',
        },
      },
      required: ['worker', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_close',
    description:
      'Close a worker and free its concurrency slot. Finished workers still count against the limit until closed. Closing does not delete the session.',
    inputSchema: {
      type: 'object',
      properties: { worker: { type: 'string', description: 'task_name or session id.' } },
      required: ['worker'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_answer',
    description:
      'Answer a pendingQuestion once. For workflows copy worker, workflowId, operationId and instance from the latest dsh_workflow response. Resolve technical issues from evidence. Ask the user in the current conversation before making product, authority or scope decisions.',
    inputSchema: {
      type: 'object',
      properties: {
        worker: { type: 'string', description: 'task_name or session id of the blocked worker.' },
        workflowId: { type: 'string', description: 'Required for workflow questions.' },
        operationId: { type: 'string', description: 'Current workflow attempt.' },
        instance: { type: 'string', description: 'Current question instance. Never reuse it.' },
        answers: {
          type: 'array',
          description: 'One entry per pending question.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Question id, copied from pendingQuestion.' },
              selected: {
                type: 'array',
                items: { type: 'string' },
                description: 'Chosen option labels; use an empty array with a custom answer.',
              },
              custom: { type: 'string', description: 'Free-form answer when no option fits.' },
            },
            required: ['id', 'selected'],
            additionalProperties: false,
          },
        },
      },
      required: ['worker', 'answers'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_list_workers',
    description: 'List the workers this bridge started, with their task_name, session id, and live status.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_dispatch',
    description:
      'Deliver one message into a session created by this Bridge and start a turn. Returns the request id and the session event sequence at dispatch time; pass that sequence to dsh_read_result to collect the answer.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Target DSH session id, from dsh_list_sessions.' },
        text: { type: 'string', description: 'Message text to deliver.' },
        mode: {
          type: 'string',
          enum: ['queue', 'steer'],
          description: 'queue delivers as the next user turn; steer adds it to a running turn. Defaults to queue.',
        },
      },
      required: ['sessionId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_wait',
    description:
      'Return early on pendingDecisions (use dsh_decide). Otherwise wait until any worker reaches a final state, then return per-worker status. A finished worker carries its final answer only. Long waits beat polling: pass timeoutMs: 240000, and when the reply still lists "running" workers, call this again instead of ending the turn.',
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          items: { type: 'string' },
          description: 'Worker names or session ids.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Wait timeout in milliseconds. Default 240000, min 1000, max 240000.',
        },
      },
      required: ['targets'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_read_result',
    description:
      'Long-poll one session for assistant text produced after the given event sequence. Returns as soon as text appears, when the turn ends, or when the wait expires. Only sessions this bridge dispatched to are readable.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Session id returned by dsh_dispatch.' },
        sinceSeq: { type: 'number', description: 'The seqAtDispatch value returned by dsh_dispatch.' },
        waitSeconds: {
          type: 'number',
          description: `How long to wait for the answer, at most ${MAX_WAIT_SECONDS}. Defaults to the plugin config.`,
        },
      },
      required: ['sessionId', 'sinceSeq'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_list_sessions',
    description:
      'List sessions created by this Bridge with metadata only: id, title, working directory, running state, and last activity. Never returns message content.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

const string = { type: 'string' }
const number = { type: 'number' }
const bool = { type: 'boolean' }
const strings = { type: 'array', items: string }
const target = { worker: string, operationId: string }
const route = { type: { ...string, description: 'Configured task category. Explicit model takes priority.' }, budget: number }
const isolation = { type: 'string', enum: ['worktree'] }
const schema = (properties: Properties, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
for (const tool of TOOLS) {
  if (['dsh_spawn', 'dsh_task', 'dsh_followup'].includes(tool.name)) Object.assign(tool.inputSchema.properties, route)
  if (['dsh_spawn', 'dsh_task'].includes(tool.name)) Object.assign(tool.inputSchema.properties, {
    isolation, request_id: { ...string, maxLength: 200, description: 'Stable client key. Repeat identical inputs to recover without resending.' },
    retry: { ...bool, description: 'Explicit retry only after refusal or dsh_abort. Inspect the original session first.' },
  })
  if (tool.name === 'dsh_list_workers') tool.inputSchema = schema({ root: string, status: string, offset: number, limit: number, include_text: { ...bool, description: 'False for compact IDs only. Advance offset by rows returned until empty.' }, includeResults: bool })
}
const checks = {
  type: 'array', minItems: 1, maxItems: 12,
  items: schema({ command: string, minPassed: { type: 'integer', minimum: 1 } }, ['command']),
}
const tasks = { type: 'array', minItems: 1, maxItems: 24, items: schema({
  name: string, type: string, message: string, model: string, reasoningEffort: string, dependsOn: strings,
  files: { ...strings, description: 'Owned project-relative paths, [] for read-only. Required in orchestration.' },
  acceptance: string, isolation,
}, ['name', 'message']) }
const requestId = { ...string, maxLength: 200, description: 'Stable workflow key scoped to absolute cwd. Recover via dsh_workflow without dispatch.' }
const batch = { request_id: requestId, manualGrant: { ...string, description: 'Manual mode only. One-time value from the current explicit DSH request hook.' }, tasks, cwd: string, goal: string, concurrency: number, retries: number, budget: { type: 'number', exclusiveMinimum: 0,
    description: 'Total workflow spending limit, including planning, retries and review. Requires configured prices and serializes execution. The final model call may overrun.' },
  timeoutMs: number, workspace: bool, isolation, autoClose: bool, waitFor: { enum: ['all', 'any', 'first_success'], type: 'string' } }

function add(name: string, description: string, properties: Properties, required?: string[]) {
  TOOLS.push({ name, description, inputSchema: schema(properties, required) })
}
add('dsh_status', 'Inspect pendingDecisions, activity, usage and changes by worker or operationId.', target)
add('dsh_decide', 'Show new pendingDecisions in this conversation. Pass workflowId or targets. No answer arguments. Set reopen only when the user explicitly asks to revisit deferred requests. After MCP reconnect, pass the original dispatch receipt’s reopenKey with reopen:true for ordinary questions only. Never share it. After submitting, refresh the same run.', { workflowId: string, targets: strings, reopen: bool, reopenKey: string })
add('dsh_result', 'Read a retained result, observed checks and current worktree changes. Use nextOperationId for a routed retry, or worker for its latest attempt.', target)
add('dsh_logs', 'Read up to 50 scoped activity events by worker or operationId.', { ...target, limit: number })
add('dsh_cancel', 'Cancel the current active turn only. Check confirmed before retrying.', { ...target, timeoutMs: number })
add('dsh_abort', 'Clear an unchanged unknown dispatch by request_id or worker after inspection. Does not cancel a host turn. Use dsh_cancel for active work.', { request_id: string, worker: string })
add('dsh_usage', 'Aggregate retained usage by project, type and model. Day is UTC YYYY-MM-DD.', { root: string, day: string, model: string, type: string })
add('dsh_worktree', 'Inspect isolated changes. Applying selected files or removing a clean tree requires explicit user authorization and confirm:true. No commit.', {
  ...target, action: { type: 'string', enum: ['summary', 'diff', 'apply', 'cleanup'] }, files: strings, confirm: bool,
})
add('dsh_batch', 'Run a dependency graph on DSH. Off blocks new batches. Manual requires a hook grant. Use returned workflowId to continue waiting, never resubmit. Default autoClose true.', batch, ['tasks'])
add('dsh_policy', 'Read the project mode, planning, routing and acceptance rules before orchestration.', { cwd: string, hook: { type: 'string', enum: ['UserPromptSubmit', 'PreToolUse'], description: 'Reserved for the local Codex hook. Returns only activation metadata.' } })
add('dsh_orchestrate', 'Manual mode requires a current hook grant. A subagent request alone does not select DSH. Pass a goal and absolute cwd. Caller planner supplies tasks with files and acceptance. DSH executors only. Track via dsh_workflow.', {
  ...batch,
  tasks: { ...tasks, items: schema({
    ...tasks.items.properties,
    requiredChecks: { ...checks, description: 'Exact foreground checks this worker must pass on each attempt. No secrets. minPassed requires node --test.' },
  }, ['name', 'message', 'files', 'acceptance']) },
  reviewChecks: {
    ...checks,
    description: 'Required independent reviewer checks per revision in the shared checkout. Give exact foreground test commands without secrets. The reviewer must run them via bash. The bridge only observes. minPassed requires node --test counts.',
  },
  compactTools: { type: 'boolean', description: 'Limit development, research and planning turns to local development tools on supported hosts. Pass false for external integrations.' }, planner: { ...string, description: 'caller or a DSH provider/model' }, maxRevisions: number, independentReview: bool,
}, ['goal', 'cwd'])
add('dsh_workflow', 'Track runs through completion. Show new pendingDecisions via dsh_decide here. Otherwise handle pendingQuestion via dsh_answer. Supply feedback for acceptance or revision. When canReparse is true, use reparse with control.operationId to read the saved review without dispatching. If canRetryReview, retry_review with current control.operationId and confirm:true requests one paid follow-up with the same reviewer for missing evidence or a malformed verdict. Resume paused work after checking it. Only on user request, rerun cancelled work with confirm:true under a new ID. Manual reruns require a fresh hook grant.', {
  additionalChecks: { ...checks, description: 'Only for this revision of the named task. Add focused checks to its original requirements.' },
  cwd: string, request_id: requestId, attention: bool, createdAfter: { ...number, description: 'Unix milliseconds (inclusive)' },
  evidence: schema({
    repo: { ...string, description: 'GitHub owner/repo. Caller observation only. Never grants approval.' },
    pr: number, head: { ...string, description: 'Full PR head SHA' }, revisions: number,
    observedAt: { ...number, description: 'Observation time in Unix milliseconds' },
    ci: { type: 'string', enum: ['success', 'failure', 'pending', 'cancelled', 'unknown'] },
    runId: number, runHead: { ...string, description: 'Supply run ID and actual run SHA unless CI is unknown.' },
  }, ['repo', 'pr', 'head', 'revisions', 'observedAt', 'ci']),
  compact: { ...bool, description: 'Short status snapshot with revision. Read full status for all reports.' },
  since: { ...string, description: 'Last revision. Wait up to timeoutMs for changed tasks. Replace on reset, otherwise merge by name.' },
  manualGrant: batch.manualGrant, workflowId: string, operationId: string, task: string, feedback: string, timeoutMs: number, waitFor: batch.waitFor, confirm: bool,
  action: { type: 'string', enum: ['status', 'accept', 'revise', 'resume', 'cancel', 'rerun', 'reparse', 'evidence', 'retry_review'] },
})
