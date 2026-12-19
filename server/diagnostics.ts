// Canonical English fallback for MCP, logs and clients without a translation.
// The client imports only the types, so these strings ship once.
export const descriptions = {
  hookLocalOnly: 'Open the panel from local DSH to configure Codex hooks.',
  hookConfirmation: 'Confirm this hook action.',
  hookPath: 'The hook path contains unsupported characters.',
  hookNode: 'Standalone Node.js was not found. Install Node.js {0} or later and try again.',
  hookFile: 'The configuration must be a regular file without links. No changes were made.',
  hookDirectory: 'The configuration directory cannot be a symbolic link.',
  hookConflict: 'Another program changed the configuration. Check it again.',
  hookJson: 'Could not safely merge hooks.json. Check the JSON format. The file is unchanged.',
  hookHome: 'CODEX_HOME must be an absolute path.',
  hookScript: 'The hook script has changed. Installation stopped.',
  hookAction: 'Unknown hook action.',
  hookBusy: 'Codex hooks are being updated. Try again shortly.',
  projectPath: 'Expected an absolute project directory',
  candidateModel: 'Each candidate needs a model',
  modelPool: 'Invalid model pool',
  invalidMode: 'Invalid orchestration mode',
  invalidLimits: 'Invalid concurrency or revisions',
  taskType: 'Invalid task type',
  unknownWorkflow: 'Unknown workflow',
  workersStopping: 'Wait for all cancelled workers to stop before rerunning',
  cancelledWorkflow: 'Cancelled work cannot resume or be revised. Use rerun with confirm:true for a new workflow.',
  disabled: 'Orchestration is disabled for this project',
  unknownWorker: 'Unknown operation or worker',
  cannotResume: 'Only paused or blocked runs may resume',
  budgetReached: 'Workflow budget reached',
  repeatedCheck: 'The same check failed twice. Inspect the evidence before revising.',
  dispatchPending: 'Uncertain dispatch, wait for a confirmed outcome',
  dispatchRetry: 'Uncertain dispatch, inspect worker before retrying',
  resumeDispatched: 'Inspect existing dispatches and revise settled work before resuming',
  cannotCancel: 'Cannot cancel a queued, superseded or uncertain dispatch',
  cancelUnsupported: 'Host does not support cancellation',
  noActiveTurn: 'No active turn to cancel',
  cancelRefused: 'Host refused cancellation',
  forbidden: 'Forbidden',
  unsupportedAction: 'Unsupported action',
  unknownAction: 'Unknown action',
  unknownResource: 'Unknown resource',
  rerunConfirmation: 'Confirm rerun of the cancelled workflow',
  dispatchWaiting: 'Waiting for an uncertain dispatch. Check results and resume after confirmation.',
  dispatchUncertain: 'Uncertain dispatch. Inspect the session before retrying.',
  checkFailed: 'Observed check failed. Verify the failing command and revise before accepting.',
  missingUsage: 'Missing usage for a budgeted task',
  workflowUsage: 'Usage missing for a budgeted workflow',
  spendingLimit: 'Spending limit reached',
  routeRequired: 'Configure an executor or a route for {0}',
} as const

export type BridgeCode = keyof typeof descriptions
export type Diagnostic = { code: BridgeCode; params?: (number | string)[] }

export class BridgeError extends Error {
  readonly diagnostic: Diagnostic

  constructor(code: BridgeCode, ...params: (number | string)[]) {
    super(descriptions[code].replace(/\{(\d+)\}/g, (_, i) => String(params[i])))
    this.diagnostic = params.length ? { code, params } : { code }
  }
}

// Never promote a host or provider error into a trusted bridge diagnostic.
export function diagnosticOf(error: unknown) {
  return error instanceof BridgeError ? error.diagnostic : undefined
}
