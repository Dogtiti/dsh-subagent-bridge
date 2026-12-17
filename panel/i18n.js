// Only interface copy belongs here. Task data and model output stay verbatim.
export const messages = {
  title: ['任务 · DSH Bridge', 'Tasks · DSH Bridge'],
  tasks: ['任务', 'Tasks'],
  usage: ['用量', 'Usage'],
  roles: ['模型分工', 'Model roles'],
  connecting: ['正在连接…', 'Connecting…'],
  taskList: ['任务调度', 'Task dashboard'],
  refresh: ['刷新', 'Refresh'],
  all: ['所有状态', 'All statuses'],
  runs: ['执行记录', 'Run history'],
  usageCosts: ['用量与费用', 'Usage and costs'],
  quota: ['通过 dsh-quota-meter 查询余额', 'Check balance with dsh-quota-meter'],
  costNote: [
    '按保留的任务统计。今日费用以 UTC 日期结算，未配置价格的用量不计入预估费用。',
    'Totals cover retained tasks. Daily costs use UTC and exclude usage without a configured price.',
  ],
  rolesHelp: [
    '连接 Codex 后，开发任务按项目分工执行。已派发的任务保留原执行者。',
    'Once Codex is connected, each project uses its own model assignments. Active tasks keep their current models.',
  ],
  checking: ['检查中', 'Checking…'],
  checkHooks: ['检查状态', 'Check status'],
  installHooks: ['一键配置', 'Set up hooks'],
  remove: ['移除', 'Remove'],
  permissions: ['配置范围与权限', 'Scope and permissions'],
  hookScope: [
    '在本机 Codex 用户目录的 hooks.json 中添加 UserPromptSubmit 和 PreToolUse，保留已有配置并备份原文件。脚本只向本机桥发送工作目录与事件名称，不发送对话或命令。移除只会撤销本插件的 Hook。',
    'Setup backs up hooks.json in your local Codex home directory and adds UserPromptSubmit and PreToolUse without replacing other hooks. The helper sends only the working directory and event name to the local bridge. Removing the hooks leaves other entries intact.',
  ],
  hookSetup: [
    '请先连接 DSH 的 MCP 服务。首次配置或更新后，在 Codex 设置 → Hooks 中检查并信任这两项，或在 CLI 中打开 /hooks。若未收到调用，请检查连接与信任状态并新建会话。',
    'Connect Codex to the DSH MCP server first. After setup or an update, review and trust both hooks in Codex Settings → Hooks or run /hooks in the CLI. If no calls arrive, check the connection and trust settings, then start a new conversation.',
  ],
  scope: ['应用范围', 'Scope'],
  load: ['读取配置', 'Load settings'],
  mode: ['编排模式', 'Orchestration mode'],
  off: ['关闭', 'Off'],
  manual: ['手动', 'Manual'],
  auto: ['自动', 'Auto'],
  strict: ['强制', 'Strict'],
  planning: ['方案与验收', 'Planning and approval'],
  lead: ['负责人', 'Lead'],
  caller: ['当前主会话（Codex）', 'Current conversation (Codex)'],
  chooseModel: ['指定 DSH 模型', 'Choose a DSH model'],
  execution: ['执行', 'Execution'],
  executionHelp: [
    '每项任务选择一个 DSH 模型。返工沿用原会话。',
    'Each task runs on one DSH model. Revisions stay in the original session.',
  ],
  advanced: ['高级设置 · 按任务分配模型、并发与返工', 'Advanced settings · Routing, concurrency and revisions'],
  routingHelp: [
    '留空时使用默认执行池。选模失败或模型在输出、调用工具前明确返回限流等服务错误时，依次尝试其他候选和备用模型。',
    'Leave a task type blank to use the default models. If a model is unavailable or reports a service error before replying or calling a tool, the bridge tries the remaining candidates and fallback models in order.',
  ],
  concurrency: ['并发上限', 'Max concurrent tasks'],
  revisions: ['最多返工次数', 'Max revisions'],
  independent: ['验收前增加独立审查', 'Request an independent review before approval'],
  escalate: [
    '返工达到上限时，允许难题模型再尝试一次',
    'Allow one more attempt with the complex task model after the revision limit',
  ],
  save: ['保存分工', 'Save model roles'],
  detailTitle: ['任务详情', 'Task details'],
  dismiss: ['关闭', 'Close'],
  navigation: ['导航', 'Navigation'],
  search: ['搜索任务、项目或模型', 'Search tasks, projects or models'],
  taskStatus: ['任务状态', 'Task status'],
  provider: ['供应商', 'Provider'],
  projectPath: ['全部项目，或输入项目绝对路径', 'All projects, or enter an absolute project path'],
  running: ['进行中', 'Running'],
  queued: ['排队中', 'Queued'],
  pending: ['待执行', 'Pending'],
  awaiting_review: ['等待验收', 'Awaiting approval'],
  waiting: ['等待回答', 'Awaiting reply'],
  blocked: ['已阻塞', 'Blocked'],
  completed: ['已完成', 'Completed'],
  errored: ['出错', 'Error'],
  failed: ['失败', 'Failed'],
  closed: ['已关闭', 'Closed'],
  cancelled: ['已取消', 'Cancelled'],
  cancelling: ['取消中', 'Cancelling'],
  aborted: ['已中止', 'Aborted'],
  interrupted: ['已中断', 'Interrupted'],
  rejected: ['已拒绝', 'Rejected'],
  accepted: ['已接收', 'Accepted'],
  offline: ['离线', 'Offline'],
  paused: ['暂停', 'Paused'],
  dispatching: ['派发中', 'Dispatching'],
  unknown: ['待确认', 'Unconfirmed'],
  uncertain: ['回执待确认', 'Receipt pending'],
  error: ['执行错误', 'Execution error'],
  coding: ['代码', 'Coding'],
  ui: ['界面', 'UI'],
  documentation: ['文档', 'Documentation'],
  review: ['审查', 'Review'],
  complex: ['难题', 'Complex tasks'],
  research: ['调研', 'Research'],
  spawn: ['异步任务', 'Async task'],
  followup: ['续派', 'Follow-up'],
  task: ['同步任务', 'Synchronous task'],
  'task-continue': ['继续任务', 'Continued task'],
  dispatch: ['直接派发', 'Direct dispatch'],
  defaultProject: ['默认项目', 'Default project'],
  unknownModel: ['未知模型', 'Unknown model'],
  seconds: ['{0} 秒', '{0}s'],
  minutes: ['{0} 分 {1} 秒', '{0}m {1}s'],
  unpriced: ['未计价', 'Unpriced'],
  requestFailed: ['请求失败', 'Request failed'],
  flow: ['编排任务', 'Workflow'],
  plan: ['制定方案', 'Planning'],
  replan: ['调整方案', 'Replanning'],
  execute: ['执行任务', 'Execution'],
  approval: ['方案验收', 'Approval'],
  independentReview: ['独立审查', 'Independent review'],
  budgetPaused: ['预算已暂停', 'Budget on hold'],
  taskProject: ['任务 / 项目', 'Task / Project'],
  status: ['状态', 'Status'],
  model: ['执行模型', 'Model'],
  duration: ['耗时', 'Duration'],
  tokens: ['Token', 'Tokens'],
  noneMatch: ['没有匹配的记录', 'No matching runs'],
  noRuns: ['还没有执行记录', 'No runs yet'],
  tryFilter: ['换个关键词或清除筛选条件。', 'Try another search or clear the filters.'],
  firstRun: [
    '在模型分工中配置 Codex Hook 和执行模型，再回到 Codex 提交开发需求。',
    'Choose your models and set up the Codex hooks under Model roles. Then ask Codex to start a task.',
  ],
  clear: ['清除筛选', 'Clear filters'],
  setup: ['设置模型分工', 'Set up model roles'],
  today: ['今日预估费用 {0}', 'Estimated cost today {0}'],
  subtotal: ['已计价部分 {0}', 'Priced subtotal {0}'],
  missingPrice: ['{0} 次未计价', '{0} unpriced'],
  modelProject: ['模型 / 项目', 'Model / Project'],
  typeCount: ['类型与次数', 'Type and runs'],
  tokenBreakdown: ['输入 / 输出 / 缓存读写', 'Input / Output / Cache reads and writes'],
  totalTime: ['总耗时', 'Total time'],
  estimated: ['预估费用', 'Est. cost'],
  cache: ['缓存 {0} / {1}', 'Cache {0} / {1}'],
  noUsage: ['尚无已结算的任务', 'No usage recorded yet'],
  fiveHour: ['5 小时', '5 hours'],
  weekly: ['本周', 'This week'],
  monthly: ['本月', 'This month'],
  tools: ['工具', 'Tools'],
  remaining: ['{0}剩余 {1}', '{0} · {1} remaining'],
  noQuota: [
    '额度暂不可用，请检查 dsh-quota-meter 的安装和配置。',
    'Quota unavailable. Check that dsh-quota-meter is installed and configured.',
  ],
  started: ['已开始', 'Started'],
  step: ['执行步骤', 'Step'],
  delivered: ['已送达', 'Delivered'],
  modelEvent: ['模型选择', 'Model selected'],
  reply: ['模型回复', 'Reply'],
  tool: ['工具调用', 'Tool call'],
  toolDone: ['工具执行结束', 'Tool finished'],
  updated: ['更新于 {0}', 'Updated at {0}'],
  disconnected: ['连接中断', 'Disconnected'],
  stop: ['确认请求停止当前任务？已写入的文件会保留。', 'Stop this task? Files already written will be kept.'],
  resumePrompt: ['确认继续派发剩余任务？', 'Resume dispatching the remaining tasks?'],
  stopping: ['尚未确认停止，请等候状态更新。', 'Stop requested. Waiting for confirmation.'],
  changes: ['工作树变更 · {0} 个文件', 'Worktree changes · Files changed {0}'],
  conflict: [
    '与原项目存在冲突，请先核对差异。',
    'These changes conflict with the original project. Review the diff first.',
  ],
  checks: ['测试与检查', 'Tests and checks'],
  passed: ['{0}/{1} 通过', '{0}/{1} passed'],
  recorded: ['DSH 记录', 'Recorded by DSH'],
  exitCode: ['退出码 {0}', 'Exit code {0}'],
  main: ['主会话', 'Main conversation'],
  accept: ['通过', 'Approved'],
  revise: ['要求返工', 'Revision requested'],
  reviews: ['评审与返工记录', 'Reviews and revisions'],
  reading: ['正在读取…', 'Loading…'],
  flowCosts: ['编排费用', 'Workflow costs'],
  spent: ['已计价 {0}', 'Priced usage {0}'],
  totalBudget: ['总预算 {0}', 'Total budget {0}'],
  unknownCost: ['无法确认费用，已停止派发。', 'Dispatch paused because costs could not be verified.'],
  limit: ['已达到预算，停止派发。', 'Dispatch paused because the budget was reached.'],
  allowed: ['可修改文件或目录 · {0}', 'Editable files and folders · {0}'],
  readOnly: ['只读任务', 'Read-only task'],
  depends: ['依赖 · {0}', 'Depends on · {0}'],
  criteria: ['验收标准 · {0}', 'Acceptance criteria · {0}'],
  skipped: ['已跳过不可用模型 · {0}', 'Skipped unavailable models · {0}'],
  reportShort: ['模型报告（摘要已截断）', 'Model report (truncated preview)'],
  report: ['模型报告', 'Model report'],
  attempts: ['执行历史', 'Attempt history'],
  attempt: ['第 {0} 次', 'Attempt {0}'],
  retained: ['查看已保留内容', 'View retained content'],
  fullReport: ['查看完整报告', 'View full report'],
  viewRun: ['查看执行详情', 'View run details'],
  resume: ['恢复任务', 'Resume workflow'],
  cancelFlow: ['取消编排', 'Cancel workflow'],
  modelUsage: ['模型与用量', 'Model and usage'],
  directory: ['工作目录', 'Working directory'],
  noEvents: ['暂无事件', 'No events yet'],
  back: ['返回编排', 'Back to workflow'],
  next: ['查看下次尝试', 'Next attempt'],
  previous: ['查看上次尝试', 'Previous attempt'],
  resultShort: ['结果（已截断）', 'Result (truncated)'],
  result: ['结果', 'Result'],
  inspect: ['检查变更', 'Inspect changes'],
  cancel: ['请求取消', 'Request cancellation'],
  dshModel: ['DSH 模型', 'DSH model'],
  modelHint: ['选择或输入 provider/model', 'Select or enter provider/model'],
  effort: ['推理强度', 'Reasoning effort'],
  defaultEffort: ['默认强度', 'Default'],
  minimal: ['最低', 'Minimal'],
  low: ['低', 'Low'],
  medium: ['中', 'Medium'],
  high: ['高', 'High'],
  xhigh: ['超高', 'Extra high'],
  max: ['最高', 'Maximum'],
  fallback: [
    '备用模型 · 主模型不可用时依次尝试',
    'Fallback models are tried in order if the primary models are unavailable.',
  ],
  strategy: ['分配方式', 'Selection strategy'],
  round_robin: ['顺序轮转', 'Round robin'],
  random: ['随机分配', 'Random'],
  add: ['添加模型', 'Add model'],
  addFallback: ['添加备用模型', 'Add fallback'],
  offHelp: [
    '停用当前范围的编排。不会移除其他项目共用的 Hook。',
    'Disable orchestration in this scope. Shared hooks stay installed for other projects.',
  ],
  manualHelp: ['只在你明确要求“用编排模式”时派发任务。', 'Delegate only when you explicitly request orchestration.'],
  autoHelp: [
    '信任 Hook 后，开发、审查和文档任务自动交给 DSH。普通问答由 Codex 直接回答。',
    'Once you trust the hooks, DSH handles development, review and documentation tasks. Codex answers general questions.',
  ],
  strictHelp: [
    '要求 DSH 执行开发任务。Hook 会拦截直接编辑、原生子代理和多数命令。DSH 离线时仍限制这些操作。',
    'Require DSH for development. Hooks block direct edits, native subagents and most commands, even when DSH is offline.',
  ],
  removePrompt: [
    '从本机 Codex 移除 DSH 的两项 Hook？所有项目将停止自动触发，已保存的分工会保留。',
    'Remove both DSH hooks from local Codex? Automatic delegation will stop for all projects. Saved model roles will be kept.',
  ],
  updateNeeded: ['待更新', 'Update needed'],
  received: ['已收到调用', 'Call received'],
  installed: ['已写入', 'Installed'],
  unconfigured: ['未配置', 'Not configured'],
  update: ['更新配置', 'Update hooks'],
  updateHelp: [
    '配置不完整或版本有变化。更新后请在 Codex 中重新检查两项 Hook。',
    'The configuration is incomplete or outdated. After updating, review both hooks again in Codex.',
  ],
  seen: ['最近收到策略查询 · {0}', 'Last policy check · {0}'],
  trust: [
    '请在 Codex 设置 → Hooks 中信任两项 DSH Hook。发送一条消息后，点「检查状态」验证。',
    'Trust both DSH hooks in Codex Settings → Hooks. Send a message, then select Check status.',
  ],
  removed: ['已移除。', 'Hooks removed. '],
  setupHelp: [
    '为本机 Codex 写入两项用户级 Hook。首次使用需在 Codex 中确认信任。',
    'This adds two user-level hooks to local Codex. Review and trust them in Codex before first use.',
  ],
  checkFailed: ['检查失败', 'Check failed'],
  loadFirst: ['请先读取该项目的配置，再保存。', 'Load the settings for this project before saving.'],
  needExecutor: ['请选择至少一个执行模型。', 'Choose at least one execution model.'],
  needPlanner: ['请选择方案模型。', 'Choose a planning model.'],
  saved: ['已保存，新任务将使用这套分工。', 'Saved. New tasks will use these model roles.'],
}

// These messages originate in the bridge. Preserve unfamiliar diagnostics, paths
// and provider errors instead of trying to translate arbitrary server output.
const errors = [
  ['请从本机 DSH 打开面板配置 Codex Hook。', 'Open the panel from local DSH to configure Codex hooks.'],
  ['请确认 Hook 操作。', 'Confirm this hook action.'],
  ['Hook 路径包含不支持的字符。', 'The hook path contains unsupported characters.'],
  [
    '找不到独立的 Node.js 运行环境。请安装 Node.js 22 或更高版本后再配置。',
    'Standalone Node.js was not found. Install Node.js 22 or later and try again.',
  ],
  [
    '配置路径不是独立的普通文件，已停止修改。',
    'The configuration must be a regular file without links. No changes were made.',
  ],
  ['配置目录不能是符号链接。', 'The configuration directory cannot be a symbolic link.'],
  ['配置已被其他程序修改，请重新检查。', 'Another program changed the configuration. Check it again.'],
  [
    'hooks.json 无法安全合并，请检查 JSON 格式。原文件未修改。',
    'Could not safely merge hooks.json. Check the JSON format. The file is unchanged.',
  ],
  ['CODEX_HOME 必须为绝对路径。', 'CODEX_HOME must be an absolute path.'],
  ['Hook 脚本内容已被修改，已停止安装。', 'The hook script has changed. Installation stopped.'],
  ['未知的 Hook 操作。', 'Unknown hook action.'],
  ['正在更新 Codex Hook，请稍后重试。', 'Codex hooks are being updated. Try again shortly.'],
  ['请输入项目的绝对路径。', 'Expected an absolute project directory'],
  ['请为每个候选项指定模型。', 'Each candidate needs a model'],
  ['模型池配置无效。', 'Invalid model pool'],
  ['编排模式无效。', 'Invalid orchestration mode'],
  ['并发上限或返工次数无效。', 'Invalid concurrency or revisions'],
  ['任务类型无效。', 'Invalid task type'],
  ['找不到该编排任务。', 'Unknown workflow'],
  ['找不到这次操作或执行者。', 'Unknown operation or worker'],
  ['仅能恢复暂停或阻塞的任务。', 'Only paused or blocked runs may resume'],
  ['已达到编排预算。', 'Workflow budget reached'],
  ['派发状态未知，请等待确认。', 'Uncertain dispatch, wait for a confirmed outcome'],
  ['派发状态未知，重试前请检查执行者。', 'Uncertain dispatch, inspect worker before retrying'],
  [
    '恢复前请检查已派发的任务，并处理已结束的任务。',
    'Inspect existing dispatches and revise settled work before resuming',
  ],
  ['无法取消排队中、已被替代或状态未知的派发。', 'Cannot cancel a queued, superseded or uncertain dispatch'],
  ['宿主不支持取消任务。', 'Host does not support cancellation'],
  ['当前没有可取消的运行任务。', 'No active turn to cancel'],
  ['宿主拒绝了取消请求。', 'Host refused cancellation'],
  ['无权执行此操作。', 'Forbidden'],
  ['不支持此操作。', 'Unsupported action'],
  ['未知操作。', 'Unknown action'],
]

export function language(tag) {
  return /^zh(?:-|$)/i.test(tag) ? 'zh-CN' : 'en'
}

export let locale = 'en'
export function t(key, ...args) {
  if (!Object.hasOwn(messages, key)) return key
  const template = messages[key][locale === 'en' ? 1 : 0]
  return template.replace(/\{(\d+)\}/g, (_, i) => args[i])
}

export function diagnostic(value) {
  const pair = errors.find((item) => item.includes(value))
  return pair ? pair[locale === 'en' ? 1 : 0] : value
}

// Bind only the text that changes with the language. Existing controls, focus,
// pending edits and open dialogs stay in place. Detached rows can be collected.
const bindings = new WeakMap()
export function setText(node, text) {
  if (typeof text === 'function') {
    bindings.set(node, text)
    node.dataset.i18n = ''
    node.textContent = text()
  } else {
    bindings.delete(node)
    delete node.dataset.i18n
    node.textContent = text
  }
}

export function translate(node) {
  if (node.dataset.i18n != null) node.textContent = bindings.get(node)?.() ?? t(node.dataset.i18n)
  if (node.dataset.label) node.setAttribute('aria-label', t(node.dataset.label))
  if (node.dataset.placeholder) node.placeholder = t(node.dataset.placeholder)
}

export function setLanguage(tag) {
  locale = language(tag)
  document.documentElement.lang = locale
  for (const node of document.querySelectorAll('[data-i18n], [data-label], [data-placeholder]')) translate(node)
}
