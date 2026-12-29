# 编排模式 · Orchestration

[中文](#中文) · [English](#english)

## 中文

在 DSH 左侧栏点「协作空间」。如果已取消固定，从「更多」进入。协作空间独立于会话，汇总当前 DSH 实例中由桥派发的任务。进入「团队拓扑」，保留「当前主会话（Codex）」负责方案与验收。点「默认执行模型」选择 DSH 模型，点「应用」，再点「保存分工」。新安装的插件包会启用入口。升级后仍使用旧配置时，在插件配置中增加 `dashboard: true`。关闭入口不影响 MCP。

**任务流**将进行中、等待验收和已阻塞的任务置顶，已完成和已取消的任务按时间排列。按项目、状态或关键词筛选，点开任务查看阶段结论、待回答的问题和相关对话。请在发起任务的主会话中验收。

点任务流中编排卡片的**进入协作**，或在**协作空间**选择任务。点成员可查看本轮耗时、Token、文件范围和检查结果。问号表示等待回答，感叹号表示已阻塞。点**打开对话 ↗**可进入仍可用的 DSH 执行会话。未上报的数据用「—」表示。

**实时流**默认展示整组任务。卡片列出文件范围、依赖和最近的读取、编辑、搜索与检查。点 **查看问题** 可定位等待答复的成员。Studio 只展示问题，需要你决定时，主 Agent 会在发起任务的对话中询问。

点顶部小图中的成员或卡片上的 **星轨定位**，即可在 **完整星轨** 右侧查看该成员的执行记录。预览返工影响时，珊瑚色虚线标出可能受影响的下游任务。调整团队分工只影响后续任务。

**交付摘要** 在有实际回执、审查报告或编排决策时即可查看。实时流直接展示摘要，完整星轨在非回放时可从底部打开同一右栏。验收前可直接阅读 Agent 报告，决策生成后可展开报告对照。只有隔离工作树中的变更才归属到成员。返工和验收由发起任务的主会话决定。

**效能洞察**按模型和项目展示 Token、缓存命中率、执行次数与耗时。配置模型单价后才显示费用和预算。支持的供应商可通过 `dsh-quota-meter` 查询额度。

**回放协作**按实际交接顺序加速播放，拖动时间轴或用方向键逐步查看，点**返工**跳到下一次退回。连线表示任务依赖和审查关系。独立审查给出「建议通过」后仍可返工。只有主会话或指定的规划模型最终确认后，才显示「验收通过」。还没有编排或批量任务时，点**播放示例协作**即可体验并行执行、审查和返工。示例只在本地播放，不发请求、不写记录。

面板通过 DSH 的用户专属 SSE 通道接收版本号和编排活跃标记。版本变化时只刷新当前页面，离开协作空间后侧栏直接用标记更新提示点，无需逐次请求版本号。事件流中断后，即使没有活跃任务，面板也会自动重连。重试间隔从 1 秒逐次翻倍，最长 30 秒，重连成功后立即刷新一次。如果宿主从未返回有效事件，面板只在任务活跃期间每 1.75 秒检查版本号，空闲时可切回页面或手动刷新。

插件界面实时跟随 DSH 的明暗主题和语言，任务和模型回复保留原文。

### 一次配置 Codex Hook

1. 完成 [Codex MCP 连接](README.zh-CN.md#codex)，确保 DSH 和本机 Codex 使用同一个用户目录。本地 Hook 需要独立的 Node.js，建议 22 或更高版本。
2. 在本机面板选 **协作空间 → 团队拓扑 → Codex Hook → 一键配置**。面板只在本机回环地址提供安装和移除功能，安装范围为 Codex 用户级。模式与模型分工可以按项目覆盖，工作目录向上寻找最近的配置。
3. 在 **Codex 设置 → Hooks** 或 CLI 的 `/hooks` 中检查并信任两项 DSH Hook。新建会话，发送一条消息，然后回到面板点「检查状态」。**已写入**表示文件已配置，**已收到调用**表示本次 DSH 启动后收到了提交消息时的策略查询。它无法证明所有 Hook 均受信任或模型已派单。检查具体派单请看协作空间。
4. 直接说「给登录页加验证码，补测试和文档」。无需维护个人 Skill。自动模式下未安装 Hook 的客户端可以明确要求「用编排模式」或使用 MCP 提示词 `orchestrate`。

| 模式 | 行为 |
| --- | --- |
| 自动 `auto`（默认） | 通过消息提交 Hook 把开发、调试、测试、审查及项目文档请求交给 Codex 判断并编排。普通问答直接回答，允许当次明确退出 |
| 手动 `manual` | 信任两条 Hook 后，以“用 DSH”或“编排模式：”开头。普通子代理请求不触发编排 |
| 关闭 `off` | 不注入编排指令，拒绝新编排、批量及重跑。保留独立 MCP 工具及现有工作流 |
| 强制 `strict` | 要求开发走编排，并通过工具调用 Hook 拒绝直接编辑、原生子代理、普通派发捷径和大部分 Shell 命令。只允许少量简单检查命令。构建和测试应委派给 DSH |

**触发边界** 采用 [Codex 命令 Hook](https://learn.chatgpt.com/docs/hooks)。`UserPromptSubmit` 和匹配的 `PreToolUse` 通过回环 MCP 自动调用 `dsh_policy`，只提交工作目录和事件类型。Hook 不发送提示词、转录或命令内容，不会自行创建付费任务。Codex 根据当前请求决定如何调用编排工具。关闭模式也需查询模式。

**手动授权** 新建 `dsh_orchestrate`、`dsh_batch` 或经 MCP 发起 `dsh_workflow` 重跑 需要当前 Hook 生成的 `manualGrant`。授权限当前工作目录，10 分钟内可用一次，同一会话发送下一条消息即撤销。Hook 仅在本地保存摘要和过期时间。不要将授权写入任务内容。手动和强制模式在服务端拒绝直接派发，包括 `dsh_task`、`dsh_spawn`、`dsh_dispatch` 和 `dsh_followup`。询问、仅做计划或撤回时不应执行。授权检查是保守的，遇到含问号或意图不清的请求，请另发一条独立执行指令。任务流中手动确认的重新执行单独处理。查询和取消不需要授权。

**离线与限制** 命令 Hook 在 DSH 离线时尝试读取上次保存的项目模式，使用安装时的默认配置作为后备。强制模式届时仍会拦截受支持的直接执行，自动模式要求模型说明阻塞。Hook 只能约束 Codex 提供的事件，未受信任、禁用、执行器故障、超时以及未覆盖的工具都可能导致限制无法生效。不要将强制模式当成文件权限或安全沙箱。

**配置文件** 插件只在点击安装或更新时合并 `$CODEX_HOME/hooks.json`（通常为 `~/.codex/hooks.json`），保留其他条目，已有文件会在同目录生成 `.dsh-*.bak` 备份。独立辅助脚本位于 `$CODEX_HOME/dsh-subagent-bridge/`。安装命令中不含 MCP 令牌。常规升级和面板内切换模式会保留兼容的脚本及命令。若 Node 路径、端点文件、历史文件位置或离线默认模式改变，或脚本不再兼容，面板会提示「待更新」。核对原因后再更新，并在 Codex 中审查变更的命令。卸载 DSH 插件前先点「移除」，它保留个人配置、备份和模型分工。

### 负责人如何调度

[内置提示词](server/prompts.ts) 分为主会话调度、DSH 规划、单项执行和验收四部分。它们根据以下公开文档独立编写。

| 参考 | 插件采用的做法 |
| --- | --- |
| [Antigravity Orchestrator](https://antigravity.google/docs/models/) | 先读代码和定验收条件。执行者遇到接口不符、需要扩大范围或同一验证连续两次失败时，返回 `BLOCKED:` 和证据，由负责人重新判断 |
| [Codex Subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents) | 并行调查互不依赖的问题。负责人核对真实改动，避免和执行者同时做一件事 |
| [Claude Code Agent Teams](https://code.claude.com/docs/en/agent-teams) | 声明任务依赖和写入范围。调度器等待前置任务完成，同一项目内有交集的写入任务依次执行 |

例如“给登录页加验证码，补接口文档”。负责人先定义过期和重复使用时的预期行为。接口任务和界面任务可以同时改各自的文件，文档任务等接口完成再开始。负责人会核对实际改动和测试。若接口返工，调度器会让声明了 `dependsOn` 的直接和间接下游任务重新执行。无关任务保留结果。负责人还要检查工单未声明的依赖。

### 模型分工

- **方案与验收** 默认由当前会话负责。它读代码，拆工单，检查实际差异和测试，最后确认交付。指定 DSH 模型后，插件可以自动派发方案、执行和验收任务。
- **执行** 只走 DSH。每项任务选一个模型，默认顺序轮转，可改随机。模型选择失败时依次尝试其余候选和备用模型。明确指定的模型优先，失败时报告原错误。执行期间只有 DSH 明确返回限流、额度不足、服务不可用等错误并确认本轮结束，且没有助手消息或工具执行记录时，才尝试下一个候选。插话、回执丢失、取消和明确指定模型时不会自动换模。每次尝试有独立的 `operationId`，可沿 `retryOf` 和 `nextOperationId` 查看。非阻塞派发按 worker 查询最新进度。
- **按任务分工** 点任务类型，按供应商或模型名称搜索，也可以输入完整的 `provider/model`。可为代码、界面、文档、独立审查、难题和调研指定模型池。单次指定 > 项目分类 > 全局分类 > 默认执行池。没有传 `type` 的普通派发保留原来的会话选择。项目配置按绝对路径保存。面板保存当前整套分工。子目录单独配置分类路由时，继续继承父项目的模式。
- **返工** 编排与批量任务不会附加普通派发的自动假设指令。默认在同一会话由原模型处理。达到返工上限后，只有明确启用升级并配置 `complex` 才能再尝试一次。独立审查是验收前的额外一轮，最终由负责人判断。
- **阻塞与验收** 执行者以 `BLOCKED:` 报告证据后，DSH 负责人可要求原执行者在同一文件范围和验收标准内调整做法，消耗一次返工额度。若需扩大范围，或由当前会话负责方案，则等待负责人决定。工作流的 `reviews` 依次保留评审意见、返工和最终验收依据。
- **约束** 插件只向 DSH Worker 派发任务，不会启动其他代理 CLI 或原生 Codex subagent。文件清单约束调度与提示词。实际文件权限由 DSH 和本机环境决定。外部编辑不受调度器控制。
- **任务面板** 仅向 DSH 允许的所有者开放，沿用宿主的登录和网络边界，无需复制 MCP 令牌。看板显示任务进度、待回答的问题和验收意见。执行过程可从「相关对话」查看。自动关闭后，成功任务仍能通过「已完成」查到。独立部署到远程 DSH 时，页面跟随该宿主。效能洞察页能按需查询已安装的 `dsh-quota-meter` 支持的提供商，供应商额度和本地预估费用分开显示。

**避免重复联测**　启用 `independentReview` 且所有任务共享同一工作目录时，在目标里写明联测命令和预期证据。执行者只做局部验证，独立审查负责统一联测。返工后先查受影响的部分，通过前再核齐全部证据。跨服务、独立环境、测试矩阵和用户明确指定的检查仍单独安排。关闭独立审查时，请指定检查负责人。

例如，实现与测试并行时，实现者通过自己的语法检查即可交付。仅供后续联测使用的测试文件尚未生成，无需等待或报告阻塞。如果当前任务本身需要另一个任务的产物，请用 `dependsOn` 声明依赖。必需输入缺失或权限不足时仍应报告阻塞。

插件通过提示词分配检查，不拦截 DSH 工具。单次编排派发中，若同一条可识别的前台检查命令连续两次失败，插件会请求停止该执行者，等宿主确认结束后标记阻塞。管道、后台命令和复合命令不计入。检查记录不保存命令参数和输出。

**重新解析审查回执**　旧版遇到 JSON 之后的补充说明时可能把已完成的审查标为阻塞。当 `canReparse` 为真，在任务详情中选择「重新解析审查回执」，或调用 `dsh_workflow({ workflowId, action: "reparse", operationId: control.operationId })`。只读取本轮已保存的原文，不重跑任务或调用模型。调用方负责验收时，审查意见仍需主 Agent 核实。若下一步需要派发模型，编排会暂停等待显式恢复。回执缺失、截断、结论冲突或明确报阻塞时请检查原始回复。

在共享工作区启用独立审查时，可给 `dsh_orchestrate` 传入 `independentReview: true` 和 `reviewChecks: [{ command: "node --test test/api.test.mjs", minPassed: 2 }]`。每轮由审查者亲自运行指定检查。桥核对命令和结果，缺少回执时阻止验收。请勿在任务说明或指定命令中包含秘密。

主会话可在每个执行任务的 `requiredChecks` 中声明必跑命令，格式与 `reviewChecks` 相同。使用独立的前台 bash 调用。管道、重定向和后台运行不能证明测试成功。缺少回执会阻止下游任务和审查。查看 `tasks[].evidence`，用 `revise` 让原任务重跑，必要时通过 `additionalChecks` 追加检查。所有声明的检查都需要当前执行轮次的回执。

在共享工作区启用独立审查后，可用 `reviewFacts` 核对已知事实，例如 `[{ task: "queue", path: "src/queue.ts", question: "重试会沿用原操作 ID 吗？", expected: false }]`。省略 `task` 时所有执行者都须回答。指定执行者和独立审查者分别用 `read` 读取源码，双方都看不到预期值，审查者也看不到执行者的结构化答案。通过时只提交按问题排序的布尔数组 `facts` 和整数行号数组 `lines`，审查者另加 `accept: true`。桥根据答案生成结论，并核对每个非空行是否出现在答题者本人的带行号读取记录中。记录缺失或格式无法识别时无法通过。发现风险请报告阻塞或要求返工，需要文字交付的任务请单独分配。主会话仍需核对引用的代码是否支持结论。

如果 `canRetryReview` 为真，先读原回复和 `control.evidence`。在主会话确认后，用 `dsh_workflow({ workflowId, action: "retry_review", operationId: control.operationId, confirm: true })` 让原审查者补做缺失检查或更正结论格式。只增加一次模型调用，保留原回执，不重跑子任务。Studio 只显示提示。补交格式和补查证据都会在同一会话创建新操作。前者只重新解析新回复，后者可以使用工具。

**检查范围**　`reviewChecks` 支持 1–12 条互不重复的可识别前台测试命令。只在独立审查中使用，不适用于隔离工作树。桥保留调用方声明的任务规格，观察宿主的前台 bash 工具回执，不直接执行命令。执行时去掉两端空白后逐字匹配，同名测试工具、其他任务、上一轮的成功结果都不能替代。可选正整数 `minPassed` 只适用于 `node --test`。检查结果使用从 1 开始的编号，`control.evidence.missing` 给出缺项。命令失败和不确定派发仍需按原流程核查。

未显式指定命令时，新任务若已有工具活动、检查或工作树变更，独立审查者至少要有自己的读取、搜索或通过的检查记录。此时桥无法根据自然语言判断具体套件是否运行。纯文本审查和升级前的历史工作流保持兼容。审查者给出的文件位置仍需核实。

**重新执行**　取消后不能恢复或返工。等 `canRerun` 为真，用户确认后调用 `dsh_workflow({ workflowId, action: "rerun", confirm: true })`。新任务从头执行，可能再次改动文件并产生费用。原记录的 `rerunId` 与新记录的 `rerunOf` 相互关联。重复确认返回同一新任务。

升级后如果 MCP 客户端看不到 `rerun` 或 `confirm`，先运行 `npm run verify:install` 核对安装与运行版本。版本一致时，重新连接客户端以刷新工具列表。请勿用历史任务试跑来检查参数。

### 找回任务与核对交付

可在派发时指定绝对路径 `cwd` 和唯一的 `request_id`。断线后先用同一对参数调用 `dsh_workflow` 查询。保留返回的 `workflowId`，需要增量更新时用 `compact: true` 获取初始快照，再将字符串 `revision` 传给 `since`。数字 `revisions` 是返工次数。用 `action: "evidence"` 附上当前轮次的 PR 和 CI 观察记录，验收仍由主会话独立决定。参见[完整示例](README.zh-CN.md#断线或换会话后找回编排任务)。

宿主支持工具范围限制时，桥在独占的派发轮次中隐藏官方 `subagent_codex`，关闭工具精简后仍生效。范围限制不能替代沙箱。宿主不支持过滤、已有任务正在运行或排队时，不能保证隐藏工具。普通会话和全局设置不变。

### 一次完整的调用

```js
// 先读取项目规则，再由主会话给出工单。只传 goal、cwd 时，默认返回 plan_required。
dsh_policy({ cwd: "/work/shop" })
dsh_orchestrate({
  cwd: "/work/shop", goal: "增加登录验证码",
  tasks: [
    { name: "api", type: "coding", files: ["src/login", "test/login"],
      message: "实现服务端校验，复用现有验证码服务", acceptance: "错误、过期、重复使用均有测试" },
    { name: "docs", type: "documentation", files: ["README.md"], dependsOn: ["api"],
      message: "记录接口和失败行为", acceptance: "请求参数与实现一致" }
  ]
})
// 后续沿用返回的 workflowId。等待到期不会重新发送任务。
dsh_workflow({ workflowId, timeoutMs: 240000 })
dsh_result({ operationId })
dsh_logs({ operationId, limit: 10 })
// 根据实际检查结果选择一项
dsh_workflow({ workflowId, action: "revise", task: "api", feedback: "补过期边界测试" })
dsh_workflow({ workflowId, action: "accept", feedback: "已核对差异和实际测试结果" })
```

| 工具 | 行为 |
| --- | --- |
| `dsh_policy` | 获取内置调度指令与当前项目分工。提示词源文件为 [server/prompts.ts](server/prompts.ts) |
| `dsh_orchestrate` | 建立编排，默认立即返回。工单须有名称、范围、目标和验收标准。只读任务使用 `files: []` |
| `dsh_workflow` | 无参数时列出编排。有 ID 时查看进度、验收、返工、取消或恢复。重启时已收到全部完成回执且无需再派发的批次自动结束，调用方负责验收的编排自动恢复为待验收。其余运行暂停，检查后使用 `action: "resume"`。回执丢失时保留文件占用，收到对应结束事件后才能恢复。取消中的运行会自动核对迟到的中止事件 |
| `dsh_batch` | 批量执行独立或带依赖的任务，可只提供 `name` 和 `message`。支持 `waitFor: "all" / "any" / "first_success"`。提前返回后其余任务继续执行。默认自动关掉已完成 worker，保留结果。采用批次 `isolation: "worktree"` 时，即使省略 `files` 也会创建独立工作树 |
| `dsh_status` | 通过 `worker` 或 `operationId` 查看状态、时间、用量、最近活动及隔离目录的改动统计 |
| `dsh_result` / `dsh_logs` | 按派发 ID 获取截断上限内的答案或最近 50 个事件的摘要。日志不包含工具参数和工具输出 |
| `dsh_cancel` | 请求停止正在运行的这一轮。只有 `confirmed: true` 表示已收到中止事件。宿主不会取消队列，旧任务、结果未知和未轮到的任务不能直接取消。要阻止后续编排派发，使用 `dsh_workflow` 的 `cancel` |
| `dsh_list_workers` | 默认返回最近 50 个 worker，答案摘要最多 160 字符。支持 `root`、`status`、`offset`、`limit`（最多 200）和 `includeResults`。`phase` 表示执行结果，`closed` 表示名额已释放。旧客户端仍可按 `status: "closed"` 查询 |
| `dsh_usage` | 按项目、类型、执行模型汇总保留的记录。可按 `root`、`type`、`model`、UTC 日期 `day` 过滤 |
| `dsh_worktree` | 预览、检查冲突、选择文件合入或清理独立目录 |

### 模型预检和验收

在创建会话或工作树之前，插件先通过宿主模型目录和调用配置检查候选模型。分类路由按配置的模型池和备选顺序尝试。未列备选的分类可回退到已配置的默认执行池。显式指定的模型保持固定，所有候选均不可用时返回阻塞原因。查看 `skippedModels` 可了解跳过的候选。旧宿主若只在创建会话后才能判定选模失败，插件会尝试归档自己新建、确认空闲且没有提交过提示的空会话。

审查摘要优先保留源码位置、风险说明和实际检查记录，优先核查受影响的代码，按需补测。工具过滤仅在宿主支持时生效。未能应用时，新回执通过 `toolScope.unsupported` 和 `toolScope.reason` 说明原因，Studio 同步显示提示。工具过滤不提供沙箱隔离。

默认按开发、规划、审查、研究等角色精简编排任务的工具说明。研究任务保留已注册的 `web_search` 和 `web_fetch`。支持范围限制的宿主会在该轮内提供本地开发工具，`toolScope` 显示可用及选用数量。外部集成或特殊工具有需求时，可将 `dsh_orchestrate` 参数或 `orchestrator.compactTools` 配置设为 `false`。交接时限制依赖报告的篇幅，保留首尾和实际检查。目标、验收条件、文件范围和返工意见单独传递。

`dsh_workflow` 的工单报告最多预览 1500 字符。超长时返回 `truncated: true` 和 `result` 调用参数，使用 `dsh_result({ operationId })` 读取已保留的完整报告。若超过 `maxResultChars`，`retentionLimitReached` 表示原文也只保留到配置上限。验收以实际文件和检查记录为准。编排中未被相同命令重跑通过的失败检查会阻止验收。无法识别的命令仍需手动核实。

### 可选配置

下列模型与费率仅为示例。分工也可直接在面板设置。插件不附带任何用户的渠道、费率或账号信息。

```yaml
config:
  dashboard: true
  orchestrator:
    mode: auto
    planner: caller
    executor:
      pool:
        - { model: "provider/fast", reasoningEffort: high }
        - { model: "provider/other" }
      strategy: round_robin
      fallback: ["provider/backup"]
    concurrency: 8
    maxRevisions: 1
    independentReview: false
    escalate: false
  routes:
    review: { model: "provider/reviewer" }
    complex: { model: "provider/reasoner" }
  projectRoutes:
    /work/shop:
      documentation: { model: "provider/writer" }
  currency: USD
  prices:
    provider/fast: { input: 1, output: 3, cacheRead: 0.1, cacheWrite: 1 }
  dailyBudget: 10
  taskBudget: 1
```

存在未计价记录时，对应的汇总费用（`spent`、`estimatedCost` 或 `today`）返回 `null`。部分计价时另列已知小计和未计价次数。明确配置为零的费率仍显示零。费率按每百万 token 配置。DSH 上报的非缓存输入、输出、缓存读写分别计价，缓存费率缺省时采用输入价。插话在 DSH 实际投递时切分用量。日预算按 UTC 计算。普通派发的 `budget` 限制本次操作。未定价模型无法按金额拦截。重启保留当天累计费用，调整币种前请先归档原记录。

`dsh_batch` 和 `dsh_orchestrate` 的 `budget` 是整次工作流的总预算，包含方案、所有任务、重试、重新规划、返工和评审。设置后会串行派发，每次按剩余额度执行，并受 `taskBudget` 限制。需要给每个候选模型配置输入和输出价格。费用达到上限或已完成的请求缺少用量时停止派发。通过 `spent`、`budget`、`budgetExceeded` 和 `unpriced` 核对。所有金额限制都是**软限制**，单次模型请求可能超额，实际效果依赖宿主上报用量和支持取消。

批量与编排最多 24 项，并发参数 1–32，仍受全局 worker 名额和频率限制。默认 `retries: 0`，最多两次，只对已结束的执行失败重试。依赖未完成、同目录写入范围重叠的工单会排队。使用 `files` 显式声明范围才能进行冲突调度。审批、付费操作、部署以及向外部发送消息仍按原有权限处理。

### Git 隔离

```js
dsh_spawn({ task_name: "feature", cwd: "/work/shop", message: "补测试", isolation: "worktree" })
dsh_worktree({ operationId, action: "diff" })
// 仅在用户确认后执行
dsh_worktree({ operationId, action: "apply", files: ["test/login.js"], confirm: true })
dsh_worktree({ operationId, action: "cleanup", confirm: true })
```

使用 `cwd` 指定 Git 仓库根目录。`dsh_status`、`dsh_result` 与 `dsh_worktree` 提供文件和差异摘要，`checks` 列出最多 40 项识别到的前台 Bash 测试或构建检查。它记录运行器、结果及可用的退出码，不保存命令参数或原始输出。每项检查请单独在前台运行，例如 `node --test check.test.mjs`。管道、重定向、组合命令和后台任务会被跳过，因为它们可能掩盖实际退出码。缺少记录不能视为通过。

从项目根目录的当前 HEAD 新建 `feat/dsh-…` 分支，目录位于 `~/.codex/worktrees/<name>/<repo>`，可配置 `worktreeRoot`。不复制未提交的修改。项目仍按原仓库归属。不同 worktree 不会自动同步，依赖任务能得到前序报告和工作目录。需要上游改动时，先核对并合入或使用同一目录串行执行。应用只写明示文件，先检查冲突，不提交、不推送。清理只移除干净工作树，保留分支。

注册表以用户权限保存工单、工作目录、模型配置、结果和用量。默认目标为 200 个 worker、200 次派发、100 个工作流。进行中的工作、未关闭的计数 worker、未清理的隔离目录和待验收任务可能超过目标，以避免丢失状态。请勿在任务中放入密钥。

## English

Follow the [setup steps](README.md#orchestration-mode) to connect Codex, select execution models and enable automatic delegation. Choose **Collaboration** in the DSH sidebar or under **More** if unpinned. Task flow lists tasks dispatched by the bridge across this DSH instance, even when no conversation is open. If it is missing after an upgrade, add `dashboard: true` to the plugin configuration. The owner-only API serves JSON and streams revisions to the native DSH view.

**Task flow** puts running, blocked and review-ready work first. Completed and cancelled tasks appear in a timeline. Filter by project or status, or search for a task or model. Open a task to see outcomes, pending questions and related conversations. Accept work in the conversation that started it.

Use **Open collaboration** on a workflow card or choose a workflow in **Collaboration**. Select a worker to see the duration, tokens, file scope and checks for that attempt. A question mark indicates a pending question. An exclamation mark indicates a blocker. Choose **Open conversation ↗** to visit an available DSH session. A dash indicates missing data.

**Live feed** opens with the entire workflow. Cards show file scope, dependencies and recent reads, edits, searches and checks. Choose **View question** to locate a waiting worker. Studio displays questions read-only. The lead asks for your input in the original conversation.

Select a worker in the mini diagram or choose **Locate** on its card to open the **Orbit** inspector on the right. When you preview a revision, dashed coral lines identify downstream tasks it could affect. Routing changes apply to future work.

**Delivery** appears as soon as there are observed results, a report or a decision. Read it inline in Live feed or open it from the bottom of Orbit outside replay. The same inspector shows the Agent report before approval. Once a planner decision arrives, expand the report to compare them. Only isolated worktree changes are attributed to workers. The original planner controls revision and approval.

**Insights** breaks down tokens, cache hits, runs and time by model and project. Costs and budgets appear only when model prices are configured. Use `dsh-quota-meter` to check quotas for supported providers.

**Replay** follows recorded handoffs. Drag the timeline or use the arrow keys to step through them. **Revision** jumps to the next request for changes. Paths show dependencies and reviews. After “Approval recommended”, the owner can still request changes. Only final approval by the caller or the designated planner marks the workflow as accepted. Before your first workflow or batch, **Play sample workflow** demonstrates parallel work, review and revision entirely in memory, without making requests or saving records.

The owner-only DSH channel sends a revision number and a workflow activity flag over SSE. The active page refreshes when its data changes. Outside Studio, the sidebar updates its indicator from the flag without requesting each revision. If the stream drops, the panel reconnects even when idle. The retry delay doubles from 1 second up to 30 seconds. The first event after reconnection triggers a refresh. If the host never delivers a valid event, the panel checks the version every 1.75 seconds during active work. When idle on those hosts, return to the page or refresh manually.

The native view follows the DSH theme and language. Tasks and model responses keep their original text.

### Verify the Codex hooks

The local installer requires standalone Node.js (22+ recommended). It backs up any existing `$CODEX_HOME/hooks.json`, merges the two [command hooks](https://learn.chatgpt.com/docs/hooks) into that file and writes a helper under `$CODEX_HOME/dsh-subagent-bridge/`. You still need to register the MCP server and trust the hooks in Codex.

After trusting both hooks, send a request in a new Codex conversation. Return to **Team topology** and select **Check status** under **Codex Hook**. A timestamp confirms that the bridge has received a policy lookup since DSH started. Saving the configuration alone does not confirm that the hooks ran.

Routine upgrades preserve compatible helpers and commands. Switching modes in Studio also leaves them unchanged. If the Node executable, endpoint or registry path, offline default, or supported helper changes, check **Update needed** before updating. Review changed commands in Codex. The bridge never grants trust.

Before uninstalling DSH, choose **Remove** under **Codex Hook**.

### Orchestration modes

Mode defaults to `auto`. The hook queries policy for the working directory on prompt submission and matching tool events. It sends only the directory and event type. Codex decides which tasks to delegate, with no trigger phrase for development requests. Use `manual` for explicit activation or `off` to disable new orchestration. In `strict`, PreToolUse rejects ordinary edits, native subagents, direct dispatch shortcuts and most shell commands. Offline checks use saved project preferences and installation defaults. Coverage depends on Codex events, trust and a working hook runtime. These checks cannot replace OS permissions. In manual mode, trust both hooks and start with “Use DSH”. New workflows, batches and MCP reruns require a single-use `manualGrant` scoped to the current directory. It expires after ten minutes or at the next prompt in the same session. Only a digest and expiry are saved locally. Keep grants out of worker messages. The server rejects direct task, spawn, dispatch and followup in manual and strict modes. Questions, plan-only requests and withdrawals should never start work. Use a separate imperative for execution if punctuation or mixed intent prevents activation. A confirmed rerun in the owner panel is a separate user action. Off blocks workflows, batches and reruns while keeping standalone MCP tools. Status and cancellation remain available. In auto mode without hooks, request orchestration explicitly. No personal skill is required. Use the [example](#一次完整的调用) with a project root and an array of tasks. Omit tasks to request a plan from a configured DSH planner. In caller mode this returns planning instructions.

### Recovery and observations

Launch with an absolute `cwd` and unique `request_id`. Query `dsh_workflow` with the same pair after a disconnect. Keep the returned `workflowId`. Request a `compact: true` snapshot and pass its string `revision` to `since` for updates. The numeric `revisions` counts rework rounds. Use `action: "evidence"` for the current PR and CI observation. Acceptance remains a separate decision. See the [examples](README.md#find-a-workflow-after-reconnecting).

On supported hosts the bridge hides `subagent_codex` for its own exclusive turn even with tool compaction disabled. Filtering does not provide sandboxing and cannot be guaranteed on unsupported, busy or queued sessions. Ordinary conversations and global settings remain unchanged.

### Running and reviewing tasks

The bridge's [original prompts](server/prompts.ts) draw on the public descriptions of [Antigravity planning and verification](https://antigravity.google/docs/models/), [Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents) and [Claude Code team dependencies](https://code.claude.com/docs/en/agent-teams). Workers report contract changes, scope expansion or repeated verification failures with `BLOCKED:`. Revisions invalidate and rerun declared transitive dependents. A DSH planner may issue a bounded correction within the original ownership and acceptance criteria. The caller handles scope changes. The workflow retains review decisions and evidence.

- `dsh_orchestrate` returns a workflow ID. Follow with `dsh_workflow` to inspect, resume after restart, cancel, revise a named task with feedback, or accept after verification. Independent review precedes planner acceptance. The caller must actively check the work and provide evidence. Workers never invoke native subagents via the bridge.
- For independent review in a shared checkout, pass `independentReview: true` and `reviewChecks: [{ command: "node --test test/api.test.mjs", minPassed: 2 }]` to `dsh_orchestrate`. The reviewer runs the requested checks each revision. The bridge matches observed commands and results and blocks acceptance if evidence is missing. Keep secrets out of task specifications and commands.
- For caller-planned work, put each worker’s mandatory commands in its `requiredChecks` using the same format as `reviewChecks`. Use separate foreground bash calls. Pipelines, redirects and background runs cannot establish success. Missing receipts block dependent tasks and review. Inspect `tasks[].evidence` and revise that task. Use `additionalChecks` on revision to append checks. All declared checks require receipts from the current attempt.
- For a known invariant in a shared checkout, enable independent review and set `reviewFacts` to e.g. `[{ task: "queue", path: "src/queue.ts", question: "Does a retry reuse the operation ID?", expected: false }]`. Omit `task` to assign the question to every worker. The assigned workers and independent reviewer each use `read` and answer without seeing the expected values. The reviewer also receives no worker answers. Success requires ordered boolean `facts` and integer `lines` arrays, plus `accept: true` for the reviewer. The bridge generates the findings from those answers and checks that each cited nonblank line occurred in that participant’s numbered read of the file. Missing or unsupported read records prevent approval. Use a blocker or revision request to report concerns. Leave tasks that need a prose deliverable outside this contract. The caller still checks that the cited code supports the conclusion.
- When `canRetryReview` is true, read the original reply and `control.evidence`. After confirmation in the calling conversation, request one paid follow-up using `dsh_workflow({ workflowId, action: "retry_review", operationId: control.operationId, confirm: true })`. The original reviewer completes missing checks or corrects the verdict format. Earlier receipts are retained and workers are not rerun. Studio only displays a hint. Both kinds of follow-up start a new operation in the original session. Format correction parses a new response without requesting more checks. Evidence follow-up can use tools.
- Older versions could block on notes following a valid JSON review. When `canReparse` is true, choose **Reparse review receipt** in task details or call `dsh_workflow({ workflowId, action: "reparse", operationId: control.operationId })`. This reads the current saved receipt without calling a model. Caller-led runs still require verification. Any further dispatch waits for explicit resume. Inspect the original response if the receipt is missing, truncated, contradictory or explicitly blocked.
- Supply 1–12 distinct supported foreground commands in `reviewChecks`. Isolated worktrees are excluded. The caller's specification is retained. The bridge observes foreground bash receipts and never runs the shell itself. Commands must match exactly after trimming. The optional positive integer `minPassed` requires `node --test` counts. `control.evidence.missing` lists one-based check numbers. Other workers, previous revisions and unrelated suites do not qualify. Failed checks and uncertain dispatches still require investigation.
- Without explicit checks, new independent reviews of work with observed tool use, checks or changes need their own read, search or passing check. This cannot verify a particular suite from prose. Text-only reviews and retained older workflows remain compatible. Verify source references independently.
- With `independentReview` in a shared checkout, describe joint checks and expected evidence in the goal. Workers check local changes. The reviewer checks affected areas first on revision and verifies the full suite before approval. Keep explicit requests, cross-service tests, isolated environments and test matrices separate. With review disabled, assign each check to a worker or the caller.
- A worker can finish local verification while a parallel worker is still writing tests for the reviewer. Declare required upstream artifacts with `dependsOn`. Report missing inputs or permissions that block the worker's own assignment.
- Prompts assign checks without intercepting DSH tools. When the same recognized foreground check fails twice in succession in one orchestrated turn, the bridge requests cancellation of that turn and waits for confirmation before blocking it. Pipes, background jobs and compound commands are excluded. Check records omit arguments and output.
- Cancelled work cannot resume or be revised. When `canRerun` is true and the user confirms, call `dsh_workflow({ workflowId, action: "rerun", confirm: true })`. This starts the plan from scratch and may change files and incur costs again. The original run links to the new one through `rerunId`, and the new one points back through `rerunOf`. Repeated confirmations return the same new run.
- If your MCP client still lacks `rerun` or `confirm` after upgrading, check the installed and running builds with `npm run verify:install`. Once they match, reconnect the client to refresh its tool list. You can check the schema without rerunning any work.
- `dsh_batch` accepts 1–24 tasks and supports dependencies, ownership, concurrency, up to two retries of settled failures and automatic close. Waiting for any result or first success leaves siblings running. Use the same workflow ID to collect them.
- `dsh_status`, `dsh_result`, `dsh_logs` and `dsh_cancel` accept a worker or operation ID. Check cancellation confirmation. A wait timeout never cancels or reissues a prompt. Worker listings accept root, status, offset, limit and includeResults. Default previews cover 160 characters.
- Explicit models take priority over project and global categories, then the default execution pool. The host checks catalog availability and call settings before session creation. Categories without a reserve can use the configured executor pool. Inspect `skippedModels` for skipped candidates. Selection rotates or uses random order. After selection, fallback requires a settled rate limit, quota or server error before any tool use or reply. Uncertain receipts hold ownership until confirmed. A pinned model stays pinned. Revisions reuse the worker. Optional escalation uses the complex route once after the revision limit.
- `dsh_usage` groups retained results by root, model and type. [Example prices](#可选配置) are per million tokens. A batch or orchestration budget covers planning, retries, revisions and reviews. It requires model prices and serializes the run to account for remaining funds. Per-dispatch and UTC daily budgets are estimates. Unpriced models, delayed usage and unsupported cancellation can exceed these soft limits. Provider quota is separate.
- [Worktree isolation](#git-隔离) starts at HEAD without local edits. Review the diff or conflicts using `dsh_worktree`. Applying explicitly selected files and removing a clean tree require confirmation. No automatic merge, commit, push or branch deletion. Independent trees exchange reports and paths only. Batch isolation applies to tasks without file lists as well. Observed foreground Bash checks expose the runner, outcome and available exit code. Run each check in its own foreground Bash call, for example `node --test check.test.mjs`. Pipes, redirects, chained commands and background jobs can mask the exit status, so the bridge skips them. Missing evidence does not establish a pass.
- Reviewers receive bounded excerpts that prioritize source references, caveats and observed checks. They verify affected code and skip valid checks unless explicitly required. Tool filtering is best effort. If it cannot be applied, `toolScope.unsupported` and `toolScope.reason` explain the gap in new receipts. Check Studio for warnings. A tool filter is not a sandbox.
- Development, planning, review and research turns use scoped tools where supported. Research keeps registered web_search and web_fetch tools. Pass `compactTools: false` for broader integrations. Dependency summaries are bounded. Use `dsh_result` with the supplied operation ID for a truncated preview, subject to the retention limit. Actual check failures block orchestration until the same command succeeds or the worker is revised.
- Missing prices produce null totals with unpriced counts and partial subtotals when available. After reload, confirmed receipts can restore a run to caller review without another dispatch. Pending work stays paused.
- Local state includes assignments, results, usage and settings. Retention targets are 200 workers, 200 operations and 100 workflows. Active, pending review, unclosed counted workers and worktree records may be retained longer. Keep credentials out of prompts.
