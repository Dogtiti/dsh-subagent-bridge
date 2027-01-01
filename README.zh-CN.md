# dsh-subagent-bridge

> 从 Codex、Claude Code 或其他 MCP 客户端向 DeepSeek Harness 派发任务，跟踪进度并验收结果。

[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh](https://img.shields.io/badge/DSH-%5E0.2.1--0%20%7C%7C%20%5E0.3.0--rc.1%20%7C%7C%20%5E0.4.0--rc.1-2f6fed)](https://github.com/deepseek-ai/deepseek-harness)

[English](README.md)

**v1.5.0** 在支持 MCP 表单并提供对话标识的客户端里，直接在原对话回答问题、确认方案或处理单次权限申请。已验证 DSH `0.4.1-alpha.2`。 [更新说明](docs/releases/v1.5.0.md#中文) · [升级说明](#升级说明) · [npm](https://www.npmjs.com/package/dsh-subagent-bridge)

<img src="docs/media/collaboration-zh.webp" width="100%" alt="搜索功能示例。从实时流定位等待答复的高亮任务，在完整星轨预览返工影响，再对照独立审查报告与编排决策。">

演示使用离线示例数据。插件在 DSH 宿主内运行，通过本机 MCP 服务复用会话、模型和工作区，无需读取 DSH 凭据。

## 编排模式

由当前 Codex 会话制定方案、验收结果，DSH 使用你选定的模型执行任务。

1. [将 Codex 连接到 MCP 服务](#codex)，在 DSH 左侧栏点 **协作空间**。任务流汇总当前 DSH 实例中各项目由桥派发的任务，无需先打开会话。取消固定后，可从 **更多** 进入。
2. 打开 **团队拓扑**，保留 **当前主会话（Codex）** 负责方案与验收。点 **默认执行模型**，按供应商或模型名搜索并选择，点 **应用**。需要单独指定审查或代码模型时，点对应的任务类型。最后点 **保存分工**。
3. 如需手动授权或自动派发，在 **Codex Hook** 区域点 **一键配置**。在 Codex 的 **设置 → Hooks** 中或通过命令行的 `/hooks` 检查并信任两项 Hook。

### 选择派发方式

| 模式 | 何时使用 DSH |
| --- | --- |
| 手动 | 明确说“用 DSH 审查代码”。只说“用三个子代理”不会授权 DSH，也不会禁用 Codex 原生子代理。 |
| 自动（默认） | 由主会话根据任务决定是否派发。未配置 Hook 时可明确要求编排，或选择 MCP 提示词 `orchestrate`。 |
| 强制 | 要求通过编排执行。Hook 限制直接编辑、原生子代理和多数终端命令。 |
| 关闭 | 停止新编排、批量执行和重跑，保留独立 MCP 操作。 |

手动模式下，新编排、批量执行和 MCP 重跑都需要当前目录的一次性授权。提问、只要方案或撤回请求均不授权。手动与强制模式禁止绕过编排直接派发。各模式均可查询和取消已有任务。[编排策略](ORCHESTRATION.md#中文)

### 跟踪任务与验收

**任务流**将进行中、等待验收和已阻塞的任务置顶，已完成和已取消的任务按时间排列。按项目、状态或关键词筛选，点开任务查看支持 Markdown 的阶段结论和审查意见、待回答的问题及相关对话。取消确认后，点**重新执行**可按原计划创建新任务，两次记录互相关联。请在发起任务的主会话中验收。

从任务卡点 **进入协作**。顶部选择器切换整组任务。点 **组内对话**，按成员名或模型搜索这组任务的 DSH 会话。也可以从成员卡片 **打开对话**，或在交付摘要的 Agent 报告旁点 **打开审查对话**。只有能核对来源且仍可打开的会话才会显示。

**实时流**默认展示整组任务。卡片列出文件范围、依赖和最近的读取、编辑、搜索与检查。点 **查看问题** 可定位等待答复的成员。Studio 只展示问题，需要你决定时，主 Agent 会在发起任务的对话中询问。

点顶部小图中的成员或卡片上的 **星轨定位**，即可在 **完整星轨** 右侧查看该成员的执行记录。预览返工影响时，珊瑚色虚线标出可能受影响的下游任务。调整团队分工只影响后续任务。

**交付摘要** 在有实际回执、审查报告或编排决策时即可查看。实时流直接展示摘要，完整星轨在非回放时可从底部打开同一右栏。验收前可直接阅读 Agent 报告，决策生成后可展开报告对照。只有隔离工作树中的变更才归属到成员。返工和验收由发起任务的主会话决定。

**效能洞察**按模型和项目展示 Token、缓存命中率、执行次数与耗时。配置模型单价后才显示费用和预算。支持的供应商可通过 `dsh-quota-meter` 查询额度。

**回放协作**按实际交接顺序加速播放，拖动时间轴或用方向键逐步查看，点**返工**跳到下一次退回。连线表示任务依赖和审查关系。还没有编排或批量任务时，点**播放示例协作**即可体验并行执行、审查和返工。示例只在本地播放，不发请求、不写记录。

插件界面实时跟随 DSH 的明暗主题和语言。中文环境使用简体中文，其他语言使用英文。切换语言会保留筛选条件和未保存的配置。

[查看分工、任务面板、批量编排、费用与 Git 隔离指南](ORCHESTRATION.md#中文)

## 特性

- **一次调用，一个答案。** `dsh_task` 开会话、投递消息、阻塞到这一轮结束，只返回最终的助手文本。
- **并行 worker。** `dsh_spawn` 立即返回；`dsh_wait` 阻塞到其中任意一个到达终态。
- **按次指定模型与项目。** 把 worker 钉在 `provider/model` 上、归入指定项目，且不改动 profile 默认值。
- **排队或插话。** 由调用方决定后续消息是等当前回合，还是插进当前回合。
- **三级决策。** 执行者自行处理可逆的实现细节，主 Agent 协调跨任务技术选择，需要你决定时回到原对话询问。
- **会话隔离。** 派发、问答和结果读取限定在本桥管理的 Worker 内。

## 环境要求

- DeepSeek Harness `^0.2.1-0 || ^0.3.0-rc.1 || ^0.4.0-rc.1`。

## 安装

```bash
archive=$(npm pack dsh-subagent-bridge@latest --silent)
tar -xzf "$archive"
```

在 DSH 里打开 **Plugins → 添加**，选择解压出的 `package/` 目录。启动后插件监听 `127.0.0.1:47821`，并写入端点文件：

```json
{
  "url": "http://127.0.0.1:47821/mcp/<token>",
  "port": 47821,
  "token": "<token>",
  "pid": 12345,
  "startedAt": "2026-10-22T12:30:00.000Z"
}
```

`~/.dsh/bridge/endpoint.json`，目录 `0700`，文件 `0600`。

## 连接

### Codex

```bash
codex mcp add dsh-bridge --url "$(node -p "require(process.env.HOME+'/.dsh/bridge/endpoint.json').url")"
codex mcp list                # 验证
```

需要断开连接时，运行 `codex mcp remove dsh-bridge`。

桌面 App 与 CLI 共用 `~/.codex/config.toml`，两端都能看到。token 放在 URL 路径里，因此不需要环境变量——桌面 App 从 Finder 启动时拿不到自定义环境变量。也支持 `Authorization: Bearer <token>`。

### Claude Code

```bash
claude mcp add --transport http dsh-bridge "$(node -p "require(process.env.HOME+'/.dsh/bridge/endpoint.json').url")" --scope user
```

## 用法

以下独立派发示例适用于自动或关闭模式。

```js
// 同步：等这一轮跑完，直接拿答案
dsh_task({ prompt: "审一下 server/http.ts 的错误处理", cwd: "/repo" })

// 并行派发。任一任务结束或提问时，检查结果并继续等待剩余任务
dsh_spawn({ task_name: "audit_api", message: "…", cwd: "/repo" })
dsh_spawn({ task_name: "audit_ui",  message: "…", cwd: "/repo" })
dsh_wait({ targets: ["audit_api", "audit_ui"], timeoutMs: 240000 })

// 续派：复用已有 worker 的上下文
dsh_followup({ worker: "audit_api", message: "把第 3 条展开，附上补丁" })
```

## 工具

| 工具 | 作用 |
| --- | --- |
| `dsh_policy` / `dsh_orchestrate` / `dsh_workflow` | 读取分工、启动编排、跟踪进展与验收 |
| `dsh_batch` | 按依赖关系和文件归属调度任务 |
| `dsh_status` / `dsh_result` / `dsh_logs` | 查看进度、结果和事件 |
| `dsh_cancel` / `dsh_worktree` / `dsh_usage` | 请求取消、检查隔离变更、汇总费用 |
| `dsh_task` | 同步派活：开会话、投递、阻塞到回合结束，返回最终回答，外加 `operationId`、`requestId`、`usage` 和实际使用的模型 |
| `dsh_spawn` | 异步派活：立刻返回 `task_name` + `sessionId` |
| `dsh_followup` | 在已有 worker 上再派一轮，复用其上下文 |
| `dsh_wait` | 一次等多个 worker，任一到达终态即返回 |
| `dsh_abort` | 核实后清除带请求 ID 的未知回执 |
| `dsh_close` | 关闭 worker 并释放名额（会话保留） |
| `dsh_decide` | 在发起任务的对话中展示新问题、方案或单次审批 |
| `dsh_answer` | 向等待中的执行者返回普通问题的答案 |
| `dsh_list_workers` | 列出本桥开的 worker 及实时状态 |
| `dsh_dispatch` | 向本桥创建的会话投递一条消息，返回 `requestId` 与 `seqAtDispatch` |
| `dsh_read_result` | 长轮询读取 `seqAtDispatch` 之后产生的助手文本 |
| `dsh_list_sessions` | 只列会话元数据（id、标题、cwd、是否运行、最后活动时间） |

MCP 只能列出、续接、派发或分叉本桥创建的会话。旧版只保留派发记录、无法确认创建来源时，仍可读取已保存的回执。会话离线或用户在 DSH 接手后，请另开 Worker。Worker 等待提问时，请先回答再续派或关闭。`dsh_read_result` 只返回保留的派发窗口内的回复。编排默认复用已有项目，只有显式传入 `workspace: true` 才会新建项目。

启动时插件独占端点文件和任务记录文件，成功监听后才恢复任务。端口或文件冲突时，新实例停止启动并记录原因，保留原实例的连接信息。遇到损坏或不支持的记录格式，先备份并检查任务文件。

### 响应丢失后如何恢复

直接调用 `dsh_task` 或 `dsh_spawn` 时，可以在派发前生成唯一的 `request_id` 并随任务保存（1 到 200 个字符，不含控制字符）。省略该字段时沿用原有行为。

```js
const job = { request_id: "review-7f3a", prompt: "审查 src/api.js" }
dsh_task(job)
// 断线重连后用相同参数查询，可以调整等待时长。
dsh_task({ ...job, timeoutSeconds: 10 })
```

同一请求并发调用只派发一次。再次调用时返回原操作的记录，并标记 `replayed: true`。更改任务内容、目标、路由、预算或隔离方式会产生冲突。对外的 `requestId` 是调用方提供的键，宿主每次尝试使用独立的内部 RPC ID。桥保留所有进行中和结果未知的请求，以及最多 200 个已结束的请求键。重启恢复依赖注册表成功写入，请留意 `persistenceWarning`，避免复用已淘汰的键。

- 收到 `DISPATCH_UNKNOWN` 时，用 `dsh_result({ operationId })` 查看结果，并核对 DSH 原会话。迟到的回执仍能确认任务完成，响应丢失时任务可能已经执行。
- 确认可以安全重试后，用 `dsh_abort({ request_id: job.request_id })` 清除未知回执。会话必须空闲且没有变化。**清除回执不会取消 DSH 中的任务**。取消正在执行的轮次请用 `dsh_cancel`。关闭 worker 也不会清除回执。
- 仅在清除成功或宿主明确拒绝后，调用 `dsh_task({ ...job, retry: true })` 或同样方式调用 `dsh_spawn`。恢复前会再次核验会话归属。首次派发被明确拒绝时会重新创建 worker，离线或已被用户接管的会话不能复用。
- `dsh_list_workers({ include_text: false, offset: 0 })` 省略答案，每页最多 200 条，标识符完整保留。按实际返回条数递增 offset 直到空页，也可以读取 MCP 的 `_meta.nextOffset`。普通列表默认仍为 50 条。Token 计数保持在 `usage` 第一层，`usageSource` 为 `unavailable` 时表示没有用量数据，不能按零计算。

### 断线或换会话后找回编排任务

发起 `dsh_orchestrate` 或 `dsh_batch` 时，选一个新的 `request_id`，并传入固定的绝对路径 `cwd`。两种工具在同一项目路径下共用请求 ID。并发提交相同参数只启动一次，改动任务、顺序、路由或预算会报冲突。每次等待可以设置不同超时。带 ID 的任务必须先成功保存记录才能启动。手动模式下，每次尝试派发仍需新的单次授权，只读查询无需授权。

```js
const key = { cwd: "/work/app", request_id: "release-audit-87" }
// 首次派发时传入 ...key。换会话后可直接查询
const row = await dsh_workflow({ ...key, compact: true })
const update = await dsh_workflow({ workflowId: row.workflowId, since: row.revision, timeoutMs: 30000 })
// 忘记请求 ID 时，按项目查找最近一天的待处理任务
await dsh_workflow({ cwd: key.cwd, attention: true, createdAfter: Date.now() - 86400000 })
```

请保留 `workflowId`，也可以从 Studio 任务详情复制只读查询指令。收到 `changed: false` 时保留当前快照，收到 `reset: true` 时整体替换。其他情况下按名称更新子任务、移除 `removed` 中的名称，使用最新状态及控制任务字段。验收前去掉 `compact` 和 `since` 查看完整结果。待答问题会提前唤醒等待，请按实时问题作答。游标在重启或淘汰后失效。注册表超过 100 组时会清理已结束的历史任务，其请求 ID 同时失效。找不到记录时先核对项目，避免重复派发。

在共享工作区启用独立审查时，可给 `dsh_orchestrate` 传入 `independentReview: true` 和 `reviewChecks: [{ command: "node --test test/api.test.mjs", minPassed: 2 }]`。每轮由审查者亲自运行指定检查。桥核对命令和结果，缺少回执时阻止验收。请勿在任务说明或指定命令中包含秘密。

主会话可用 `tasks[].requiredChecks` 声明该任务每次执行时都必须通过的检查。格式同 `reviewChecks`。返工只重新派发目标任务和受影响的下游任务。用 `additionalChecks` 指定的补测只适用于目标任务的本次返工。

必测项请用独立的前台 bash 命令执行。管道、重定向和后台运行不能证明通过。未列为必测的探索命令只记入 `tasks[].evidence.unverified`，不会单独阻止交付。缺少必测回执仍会阻止下游执行或验收。主会话应结合实际回执、源码和风险说明判断交付质量。

如果 `canRetryReview` 为真，先读原回复和 `control.evidence`。在主会话确认后，用 `dsh_workflow({ workflowId, action: "retry_review", operationId: control.operationId, confirm: true })` 让原审查者补做缺失检查或更正结论格式。只增加一次模型调用，保留原回执，不重跑子任务。Studio 只显示提示。补交格式和补查证据都会在同一会话创建新操作。前者只重新解析新回复，后者可以使用工具。

审查摘要优先保留源码位置、风险说明和实际检查记录，优先核查受影响的代码，按需补测。工具过滤仅在宿主支持时生效。未能应用时，新回执通过 `toolScope.unsupported` 和 `toolScope.reason` 说明原因，Studio 同步显示提示。工具过滤不提供沙箱隔离。

### 记录一次 GitHub 检查结果

主会话用现有工具核对 PR 和 Actions 运行记录后，可将结果附到工作流。传入当前返工次数 `revisions` 和 CI 运行对应的真实提交。没有运行记录时用 `ci: "unknown"`，省略 `runId` 和 `runHead`。

```js
await dsh_workflow({ workflowId, action: "evidence", evidence: {
  repo: "owner/project", pr: 42, head: pr.headRefOid, revisions: workflow.revisions,
  observedAt: Date.now(), ci: "success", runId: run.databaseId, runHead: run.headSha
} })
```

请按实际结果填写 `success`、`failure`、`pending`、`cancelled` 或 `unknown`。每组任务关联一个 PR。返工或 CI 对应的提交与所报 PR 最新提交不一致时，记录会标为过期。插件不会在后台查询 GitHub，推送后需由主会话重新核对并更新。记录证据不会触发验收、合并或发布。

效能洞察根据保留的验收记录计算首轮通过率，统计独立审查、返工及备用模型执行结果。重复派发拦截次数和查询响应字节只统计本次启动以来的数据。响应字节不能换算为实际节省的模型 Token。下图使用离线示例数据。

<img src="docs/media/insights-zh.png" width="100%" alt="离线示例中的协作结果与精简查询统计">

### 指定模型

```js
dsh_task({ prompt: "…", model: "zai-coding-cn/glm-5.3", reasoningEffort: "max" })
dsh_spawn({ task_name: "review", message: "…", model: "opencode-go/deepseek-v4.1-flash" })
```

- 写法是 `provider/model`；只写模型名时沿用当前默认 provider。
- `reasoningEffort` 可选，取值随模型。
- 不传则完全不动会话。
- 切换发生在第一次 prompt 之前，所以 worker 第一轮就已经在新模型上跑，且不会改动 profile 的默认模型。

### 团队模式

`dsh_task` 和 `dsh_spawn` 支持 `team: true`：在 worker 的第一条消息之前，给它所在的根会话开启 DSH Team 模式，worker 从第一轮就带共享任务板和队友工具。要求 Host 组合了 `@deepseek-ai/dsh-agent-team`；未组合时调用会明确报错，不会静默降级。`dsh_followup` 沿用 worker 已有的模式。

### 项目归属

DSH 把会话分组为项目；新建会话默认落在「未分组」，除非所在目录已经是项目。

```js
dsh_task({ prompt: "…", cwd: "/repo/clawer", workspace: true })    // 创建，标题取目录名
dsh_spawn({ task_name: "w1", message: "…", cwd: "/repo/clawer", workspace: "Clawer" })
dsh_task({ prompt: "…", cwd: "/repo/clawer" })                     // 只复用
```

目录不存在会先创建（登记要求目录已存在）。已是项目则复用且**不改标题**。返回里带 `workspace: { id, title, path }`。项目操作失败不会让派发失败。

### 排队或插话

DSH 的「繁忙时的发送行为」只有两种：

| `mode` | 行为 |
| --- | --- |
| `queue`（默认） | 等当前回合结束，作为新回合投递 |
| `steer` | 插入当前回合，模型在下一步就能看到 |

```js
dsh_followup({ worker: "w1", message: "接下来只改 src 下的文件", mode: "steer" })
```

两个实测结论：

1. **`steer` 不打断正在执行的工具调用。** worker 若正卡在 `sleep 90` 里，要等那次调用返回才看得到消息（实测 70 秒）。真的停下是界面上的「取消」，不是投递模式。
2. **`steer` 不新开回合** —— turn 编号不变，所以桥等的是**当前**回合结束；等「下一个回合」会一直阻塞到超时。

`dsh_task` 对运行中的会话默认拒绝，除非传 `mode: "steer"`，错误信息里也这么写。插话的回复与原任务同一回合，所以桥以**自己那条用户消息**为锚点取回答，而不是这一轮最后一条助手文本。

### 在主对话中处理决策

1. 范围内可逆的实现细节由执行者自行选择，并简要说明假设。可用 `assumeDefaults: false` 关闭这条指令，或用 `assumptionPolicy` 自定义。
2. 跨任务技术选择由主 Agent 根据已确认的需求和项目证据决定。
3. 涉及未定的产品规则、新授权、范围变化或不可逆操作，主 Agent 在发起任务的对话里询问，等待你明确答复。DSH 的权限策略始终生效。

从 v1.5.0 起，`dsh_status` 会报告正在等待的审批及其执行者、工具和原因（如有）。`dsh_task`、`dsh_wait` 和 `dsh_workflow` 会提前返回。在支持 MCP 表单并提供对话标识的客户端中，主 Agent 对新的 `pendingDecisions` 调用 `dsh_decide({ workflowId })` 或 `dsh_decide({ targets })`，用户在原对话作答。只读的 Studio 不提供审批按钮。

- 普通问题一次最多汇集 10 个请求。不同执行者可分别答复，同一请求内的题需答全。方案和权限单独展示，权限仅允许本次或拒绝。
- 留空、关闭表单或连接超时都不会授权。仍有效的请求可按用户要求用 `reopen: true` 重开。无依赖的任务在剩余并发和预算内继续。宿主撤回、任务取消或会话失效后，旧卡片不能生效。
- 撤回一题时，表单中其他执行者的答案仍然有效。后续任务排队时，`dsh_status` 优先显示当前执行者的待答请求。
- MCP 重连后，只要桥和原请求仍在运行，你可以在原对话要求继续答题。主 Agent 从派发回执取出 `reopenKey`，用 `dsh_decide({ workflowId, reopen: true, reopenKey })` 重开普通问题。独立任务改传 `targets`。凭据只用于展示普通表单，不能代答、授权或恢复方案审批。不要把凭据转发给执行者。
- `host` 表示 DSH 接管。工具缺少操作参数和申请理由时也由 DSH 处理。对话结束后不会自动弹出表单。

普通问题也支持原有流程。执行者调用 `ask_user_question` 时，等待中的 `dsh_workflow` 提前返回。主 Agent 从任务或控制步骤的 `pendingQuestion` 读取当前问题，一次提交整组答案，随后继续等待同一个工作流。

```js
const { worker, workflowId, operationId, instance } = pendingQuestion
await dsh_answer({ worker, workflowId, operationId, instance, answers: [{ id: "mode", selected: ["快速"] }] })
await dsh_workflow({ workflowId, timeoutMs: 240000 })
```

问题撤回或已过期时，重新获取当前问题，禁止将旧答案套用到新问题。独立派发的执行者仍支持 `dsh_wait` 和 `dsh_answer({ worker, answers })`。桥无法唤醒已结束的主对话，此时请回到原对话继续查询。仅宿主可处理的问题仍由 DSH 接管。

## 升级说明

1. 从 v1.1.0 升级前，等正在执行的任务结束，备份 `workers.json`。回退前再次备份，避免旧版本覆盖新记录。
2. 更新插件并重启 DSH。保留原端口与端点文件，重新连接 MCP 客户端。原对话表单适用于重连后新派发的任务。如侧栏和 **更多** 中都找不到协作空间，检查插件配置中的 `dashboard: true`。
3. 使用 Codex Hook 时，在 **团队拓扑 → Codex Hook** 检查状态。若提示更新，核对配置后更新，在 Codex 中重新检查并信任两项 Hook。确认项目的编排模式符合预期。

## 配置

```yaml
- insert:
    - id: subagent-bridge
      name: 'dsh-subagent-bridge'
      config:
        port: 47821
        dashboard: true
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；关闭后不监听、不写端点文件 |
| `port` | `47821` | 回环端口；固定端口让客户端 URL 重启后依然有效 |
| `orchestrator.mode` | `auto` | Codex 编排策略，可选 `auto`、`manual`、`strict`、`off`。一键安装 Hook 后支持自动触发 |
| `dashboard` | `false`，新安装的插件配置为 `true` | 在 DSH 左侧栏显示协作空间，仅限宿主所有者访问 |
| `endpointFile` | `~/.dsh/bridge/endpoint.json` | 端点与令牌写入位置 |
| `maxResultChars` | `20000` | 单次结果载荷上限（保留开头） |
| `taskTimeoutSeconds` | `240` | `dsh_task` 等待上限（客户端可覆盖，最大 240） |
| `assumeDefaults` | `true` | 追加「自行决策」指令 |
| `assumptionPolicy` | 空 | 替换指令正文；空表示用内置英文默认 |
| `workersFile` | `~/.dsh/bridge/workers.json` | worker 注册表（`0600`）；先写临时文件再 rename，崩溃不会写坏 |
| `maxHops` | `1` | 保留旧配置的禁用行为。`0` 禁止派发，正数均允许向 DSH 派发 |
| `dispatchPerMinute` | `10` | 每个窗口允许的派发次数 |
| `dispatchWindowMs` | `60000` | 窗口长度 |
| `maxWorkers` | `12` | 全局 worker 上限 |
| `workerTtlMs` | `86400000` | 记录过期后不再占名额 |
| `waitTimeoutMs` | `240000` | `dsh_wait` 默认超时 |
| `readWaitSeconds` | `45` | `dsh_read_result` 默认长轮询时长 |

端口被占用时宿主记录启动警告，原端点文件保持不变。

## 护栏

**速率。** `dispatchPerMinute`（默认 10）拦截突发与紧循环重试：

```
rate limit: 10 dispatches per 60s reached; retry in 23s
```

**名额。** 全局一个池子，上限 12 个（`maxWorkers`），不区分工作目录。完成的 worker 在 `dsh_close` 之前仍占名额；记录超过 24 小时自动不再计数。阻塞式 `dsh_task` 只登记、不占名额。

**项目归属。** `workspaceRegistry.create` 只按 canonical path 去重，因此不同目录可以同名。若请求新建的标题已经被别的目录占用，桥拒绝创建：worker 保持未分组，结果显示 `workspace: { skipped: true, reason: 'duplicate-title', title, existingPath, path }`。命中本目录已有项目时照常复用，不受影响。

**持久化。** `workers.json` 保存注册表与每轮基线：重启后 worker 仍在，已完成的直接回放缓存答案，冷会话报告 `offline`，目标为 200 条，活跃任务和待处理隔离目录等受保护记录可超出该数量。

**安全。** 只监听回环；每个请求都要令牌（路径或 bearer 头），常量时间比较；令牌只生成一次并持久化。拿到端点文件等价于能向会话投递消息——保持 `0600`/`0700` 权限。DSH 自身的 sandbox 与审批规则对投递内容依然生效。

## 工作原理

```
Codex / 任意 MCP 客户端
  │  POST /mcp/<token>   JSON-RPC（无状态，单次 JSON 响应）
  ▼
dsh-subagent-bridge（宿主进程内）
  · node:http 监听 127.0.0.1:47821
  · initialize / tools/list / tools/call / ping
  · sessionController.prompt({ sessionId, requestId, mode, content })
  · sessions.get(id).snapshotEvents() 读回文本
```

协议是 streamable HTTP 的无状态子集：每个 POST 返回一个 `application/json`，没有任何推送，所以结果靠长轮询取。客户端一断开，服务端立刻停止等待。

## 可选的配套 Skill

自动编排可以直接使用 MCP 和 Codex Hook，无需维护个人 Skill。若偏好通过 Skill 委派，仓库提供 `deepseek-worker`。

```bash
mkdir -p ~/.codex/skills && cp -R skills/deepseek-worker ~/.codex/skills/
```

## 兼容性

- DSH `^0.2.1-0 || ^0.3.0-rc.1 || ^0.4.0-rc.1`（`engines.dsh`）。
- MCP 协议版本 `2025-06-18`、`2025-03-26`、`2024-11-05`；未知版本回落到最新。
- 选模使用当前 worker 的会话接口。DSH 0.2 系列依赖宿主的 `selectForNextRequest` 适配，0.3 和 0.4 系列使用 `agent.model.select`。宿主只允许保存全局默认值时会停止选模。

## 可靠性与恢复

- 派发前保存会话和请求 ID。响应丢失时标记为结果未知，请先查看 `dsh_list_workers` 和原会话，再决定是否重试。明确拒绝会恢复原记录，并释放新占用的名额。
- 关闭 worker 会释放名额；后续 follow-up 可以在容量检查后重新打开。准备过程中发生关闭时，不再发送该次待派发消息。
- 取消 `dsh_task` 会结束等待，但 Host 中的任务可能仍在运行。应使用 `dsh_wait` 查看原任务，避免重复派发。
- 读取结果的游标不能越过本 bridge 首次派发的历史基线，但可回看此前由 bridge 派发产生的结果。

## 开发

预发布版本使用 `X.Y.Z-rc.N`，序号从 1 开始递增，发布到 npm 的 `next` 标签。验收通过后，正式版本使用 `X.Y.Z` 和 `latest` 标签。兼容性矩阵中的版本号属于 DSH 宿主。

使用 `npm run pack:release` 在 `output/` 生成安装包。前端、后端和安装清单共享按内容生成的构建标识。安装到默认桌面配置后，可在仓库运行 `npm run verify:install`。如果 MCP 握手返回的 `buildId` 不一致或缺失，请完全退出并重新打开 DSH 后复查。打开或刷新插件页面时也会核对前端、后端和安装包。

先运行 `npm run test:compat`，再把新旧两个安装包放在 `output/` 中，使用 `node integration/upgrade.mjs 0.24.0` 可在仓库内的独立目录验证同进程升级、重载、回退和卸载。

开发请使用 Node.js 22.18 及以上的 22.x 版本或 Node.js 24。部分测试会直接导入 TypeScript 模块。`npm run build` 对前后端进行严格类型检查，将后端编译为 ESM，并用 Vite 打包协作空间。`npm test` 和 `npm run pack:release` 都会先执行这一步。DSH 直接加载包内的 JavaScript，用户安装时无需编译。

```bash
npm ci --ignore-scripts
npm run check:i18n
npm run check:ui
npm test
npm run test:studio
npm run test:compat
npm run test:codex
```

运行 `npm run check:i18n` 可检查面板文案、插件简介与错误占位符。界面文案统一放在 `ui/i18n/index.ts`。新增插件错误时，在 `shared/diagnostics.ts` 定义稳定的错误码和英文回退文案，并在 `ui/i18n/index.ts` 补上中文模板。供应商报错和用户内容保留原文。

前端开发请参阅 [Studio 目录规范](docs/frontend.md)。运行 `npm run check:ui` 可检查文件命名、页面依赖边界和 CSS Modules 的样式引用。

协作空间复用 DSH 的 React。通用控件基于 [shadcn/ui](https://ui.shadcn.com/)、Base UI 和 Lucide，Tailwind CSS 使用专属前缀并关闭全局样式重置。画布和响应式布局保留 CSS Modules。客户端打包为单个脚本，gzip 压缩后目标为 88 KiB 以内，CI 上限为 96 KiB。安装插件无需额外下载依赖。

`npm run test:studio` 使用本机 Chrome 无头模式和离线样例，检查四个页面、项目搜索、模型分工、键盘操作、主题和语言切换，并在三种窗口宽度下检查节点位置。

`npm test` 检查桥的行为和 MCP 工具契约。回归测试模拟 50 个带简短结果和用量统计的任务，要求 `dsh_list_workers` 默认返回的文本不超过 42 KiB。测试用 UTF-8 字节数衡量响应体积，实际 Token 数取决于模型。

`npm run test:compat` 在仓库 `node_modules` 中按版本安装 DSH 测试包，使用 0.2.1-rc.5、0.2.2-rc.5、0.3.0-rc.1 至 rc.5、0.4.0-rc.1、0.4.0-rc.2、0.4.1-alpha.1 和 0.4.1-alpha.2 的会话和选模组件运行隔离 Hook、回环 MCP、限流切换、独立评审和返工验收。在 0.4.1-alpha.2 上使用 Cordis 4.3.1-alpha.3 和 DSH 的审批服务，验证审批等待、拒绝后的状态清理和 `run_code` 中的 Bash 检查回执。桌面命令传输和模型回答由测试模拟，不使用你的账号。可选的 `npm run test:codex` 需要本机 Codex CLI，会在隔离目录中检查 Hook 安装、信任状态和移除。

GitHub Actions 在 PR、推送到 `main` 和推送 `v*` 标签时运行 `tests (22)` 与 `tests (24)`。两组检查都测试解压后的安装包，Node 24 还会运行 DSH 兼容性测试。发布前可将 `vX.Y.Z` 换成计划使用的标签，执行 `RELEASE_TAG=vX.Y.Z npm run pack:release`，核对标签与 `package.json` 的版本。CI 校验标签和安装包，npm 仍需手动发布。

```text
server/index.ts     DSH 插件入口与生命周期
server/             MCP、编排、会话、模型路由和 Codex Hook
ui/                 React 组件、画布、回放与状态同步
shared/             前后端共用的 TypeScript 类型和任务依赖计算
integration/        构建、打包与兼容性验证
lib/                编译后的服务端代码（自动生成）
dist/client.js      协作空间客户端（自动生成）
```

测试覆盖 MCP 工具契约、并发派发、问答、用户接手、模型路由、取消与恢复、升级和端口冲突。

## 相关插件

| 插件 | 说明 |
| --- | --- |
| **dsh-subagent-bridge**（本仓库） | 通过 MCP 将任务派给 DSH Worker，由调用方验收结果 |
| [dsh-predict](https://github.com/Dogtiti/dsh-predict) | 预测下一条指令并显示为占位文字，`Tab` 采纳 |
| [dsh-input-history](https://github.com/Dogtiti/dsh-input-history) | 输入框中按 `↑` / `↓` 回填历史消息 |
| [dsh-quota-meter](https://github.com/Dogtiti/dsh-quota-meter) | 在模型选择器旁显示供应商额度余量 |
| [dsh-provider-icons](https://github.com/Dogtiti/dsh-provider-icons) | 在模型名旁显示供应商品牌 logo |

## 许可

MIT © [Dogtiti](https://github.com/Dogtiti)
