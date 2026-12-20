# dsh-subagent-bridge

> Delegate tasks to DeepSeek Harness from Codex, Claude Code or another MCP client. Track progress and review the results.

[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh](https://img.shields.io/badge/DSH-%5E0.2.1--0%20%7C%7C%20%5E0.3.0--rc.1-2f6fed)](https://github.com/deepseek-ai/deepseek-harness)

[中文说明](README.zh-CN.md)

<img src="https://raw.githubusercontent.com/Dogtiti/dsh-subagent-bridge/v1.1.0/docs/media/collaboration-en.webp" width="100%" alt="Two agents build search in parallel. An independent reviewer requests a UI revision and approves the updated work.">

**[Version 1.1.0](https://www.npmjs.com/package/dsh-subagent-bridge/v/1.1.0)** adds **Collaboration** to the DSH sidebar. Replay handoffs, review task results, assign models and track usage. [Upgrade notes](#upgrade-notes)

The plugin runs inside the Harness host and exposes a loopback MCP endpoint. It uses the host’s session, model and workspace services without reading DSH credentials.

## Orchestration mode

Codex plans the work and reviews the results. DSH runs the tasks on the models you choose.

1. [Connect Codex to the MCP server](#codex), then choose **Collaboration** in the DSH sidebar. It shows bridge tasks across all projects on this host, even when no conversation is open. If you unpinned it, look under **More**.
2. Open **Team topology**. Keep the current Codex conversation as the planner. Select **Default execution models**, search by provider or model, select one or more models and click **Apply**. To override a task type such as review, select its node. Click **Save model roles**.
3. For manual grants or automatic delegation, choose **Set up hooks** under **Codex Hook**. Review and trust both hooks in **Settings → Hooks** in Codex or run `/hooks` in the CLI.

**Task flow** puts running, blocked and review-ready work first. Completed and cancelled tasks appear in a timeline. Filter by project or status, or search for a task or model. Open a task to see Markdown outcomes and reviews, pending questions and related conversations. After cancellation is confirmed, **Run again** starts the original plan under a new ID and links both runs. Accept work in the conversation that started it.

Use **Open collaboration** on a workflow card or choose a workflow in **Collaboration**. Select a worker to see the duration, tokens, file scope and checks for that attempt. A question mark indicates a pending question. An exclamation mark indicates a blocker. Choose **Open conversation ↗** to visit an available DSH session. A dash indicates missing data.

**In the v1.2 development build**, Collaboration opens on **Live feed**. Each card shows the assigned scope, dependencies and recent reads, edits, searches and checks. Choose **View question** in Task flow to find a waiting worker. Questions are read-only in Studio. The lead agent asks you in the original conversation when your decision is needed. Select the pulse strip to switch to **Orbit**, then select a worker to inspect its activity or preview the impact of a revision. Routing changes apply to future work.

Delivery separates observed checks, the independent review and the planner’s decision. Only changes from isolated worktrees are attributed to a worker. An edit call alone cannot establish a file change. Dashed coral lines preview downstream impact. The original planner retains control of revisions and final approval. After approval, select the diamond on the path to see delivery details.

**Insights** breaks down tokens, cache hits, runs and time by model and project. Costs and budgets appear only when model prices are configured. Use `dsh-quota-meter` to check quotas for supported providers.

**Replay** follows recorded handoffs. Drag the timeline or use the arrow keys to step through them. **Revision** jumps to the next request for changes. Paths show dependencies and reviews. Before your first workflow or batch, **Play sample workflow** demonstrates parallel work, review and revision entirely in memory, without making requests or saving records.

The native view follows the DSH theme and language. Chinese locales use Simplified Chinese. Other languages use English. Switching languages keeps filters and unsaved edits intact.

With trusted hooks and the default `auto` mode, describe the work in plain language. In `manual` mode, start with “Use DSH” and trust both hooks. A generic subagent request stays outside DSH. In `auto` mode without hooks, ask Codex to use orchestration or select the `orchestrate` MCP prompt. Neither option requires a personal skill.

[Routing, workflows, task panel, budgets and Git isolation](ORCHESTRATION.md#english)

## Highlights

- **One tool call, one answer.** `dsh_task` opens a session, delivers the message, blocks until the turn ends, and returns only the final assistant text.
- **Parallel workers.** `dsh_spawn` returns immediately; `dsh_wait` blocks until any of them settles.
- **Per-call model and project.** Pin a worker to `provider/model` and file it under a named workspace without touching profile defaults.
- **Queue or steer.** Choose whether a follow-up waits for the running turn or is inserted into it.
- **Three levels of decisions.** Workers handle reversible details. The lead agent resolves technical questions and asks you for decisions that need your authority.
- **Session isolation.** Dispatch, questions and results stay within Bridge-managed worker sessions.

## Requirements

- DeepSeek Harness `^0.2.1-0 || ^0.3.0-rc.1`.

## Install

```bash
git clone https://github.com/Dogtiti/dsh-subagent-bridge
```

Open **Plugins → Add** in DSH and pick that directory. On start the plugin listens on `127.0.0.1:47821` and writes the endpoint file:

```json
{
  "url": "http://127.0.0.1:47821/mcp/<token>",
  "port": 47821,
  "token": "<token>",
  "pid": 12345,
  "startedAt": "2026-10-22T12:30:00.000Z"
}
```

`~/.dsh/bridge/endpoint.json`, directory `0700`, file `0600`.

## Connect

### Codex

```bash
codex mcp add dsh-bridge --url "$(node -p "require(process.env.HOME+'/.dsh/bridge/endpoint.json').url")"
codex mcp list                # verify
```

To disconnect later, run `codex mcp remove dsh-bridge`.

The desktop app and the CLI share `~/.codex/config.toml`, so both see it. The token lives in the URL path, so no environment variable is needed — the desktop app cannot receive custom ones when launched from Finder. `Authorization: Bearer <token>` works too.

### Claude Code

```bash
claude mcp add --transport http dsh-bridge "$(node -p "require(process.env.HOME+'/.dsh/bridge/endpoint.json').url")" --scope user
```

## Usage

```js
// Synchronous: wait for the turn, get the answer
dsh_task({ prompt: "Review the error handling in src/bridge.ts", cwd: "/repo" })

// Dispatch in parallel. Handle the first result or question, then wait for remaining workers.
dsh_spawn({ task_name: "audit_api", message: "…", cwd: "/repo" })
dsh_spawn({ task_name: "audit_ui",  message: "…", cwd: "/repo" })
dsh_wait({ targets: ["audit_api", "audit_ui"], timeoutMs: 240000 })

// Continue an existing worker
dsh_followup({ worker: "audit_api", message: "Expand item 3 and attach a patch" })
```

## Tools

| Tool | Purpose |
| --- | --- |
| `dsh_policy` / `dsh_orchestrate` / `dsh_workflow` | Read policy, start orchestration and verify outcomes |
| `dsh_batch` | Schedule independent or dependent tasks |
| `dsh_status` / `dsh_result` / `dsh_logs` | Check progress, results and activity |
| `dsh_cancel` / `dsh_worktree` / `dsh_usage` | Cancel work, inspect isolated changes and estimate spending |
| `dsh_task` | Synchronous dispatch: create session, deliver, block to end of turn, return the final answer, plus `operationId`, `requestId`, `usage` and the model the worker actually used |
| `dsh_spawn` | Asynchronous dispatch: returns `task_name` + `sessionId` immediately |
| `dsh_followup` | Another round on an existing worker, reusing its context |
| `dsh_wait` | Wait on several workers at once; returns when any reaches a terminal state |
| `dsh_close` | Close a worker and free its slot (the session stays) |
| `dsh_answer` | Return a decision to a waiting worker (see below) |
| `dsh_list_workers` | List workers started by this bridge and their live status |
| `dsh_dispatch` | Deliver one message to a Bridge-created session and return `requestId` and `seqAtDispatch` |
| `dsh_read_result` | Long-poll the assistant text produced after `seqAtDispatch` |
| `dsh_list_sessions` | List session metadata only (id, title, cwd, running, last activity) |

Starting in RC6, MCP lists, continues, targets and forks only sessions created by this Bridge. Earlier records without proof of creation retain their saved receipts. Start a new worker if the session is offline or a user has continued it in DSH. Answer a pending question before closing a worker or dispatching another task to it. `dsh_read_result` returns text within retained dispatch windows. Workflows reuse matching DSH projects by default. Pass `workspace: true` to create one.

Startup claims exclusive access to the endpoint and worker files and binds the port before restoring jobs. Conflicts leave the running endpoint intact. Back up and inspect the worker file if the plugin reports an unreadable or unsupported format.

### Model

```js
dsh_task({ prompt: "…", model: "zai-coding-cn/glm-5.3", reasoningEffort: "max" })
dsh_spawn({ task_name: "review", message: "…", model: "opencode-go/deepseek-v4.1-flash" })
```

- `provider/model`; a bare model id keeps the current default provider.
- `reasoningEffort` is optional and model-dependent.
- Omitted means the session is untouched.
- The switch happens before the first prompt, so the worker's first turn already runs on it, and the profile default model is not modified.

### Team mode

`dsh_task` and `dsh_spawn` accept `team: true` to enable DSH Team mode on the worker's root session before its first message, so the worker starts with the shared task board and teammate tools. It requires a Host that composes `@deepseek-ai/dsh-agent-team`; without it the call fails with an explicit error instead of silently degrading. `dsh_followup` keeps the worker's existing mode.

### Workspace

DSH groups sessions into projects; a new session lands under "Ungrouped" unless its directory is already a project.

```js
dsh_task({ prompt: "…", cwd: "/repo/clawer", workspace: true })    // create, titled after the directory
dsh_spawn({ task_name: "w1", message: "…", cwd: "/repo/clawer", workspace: "Clawer" })
dsh_task({ prompt: "…", cwd: "/repo/clawer" })                     // reuse only
```

Missing directories are created first (registration requires an existing directory). An existing project is reused without retitling. The result carries `workspace: { id, title, path }`. A failure here never fails the dispatch.

### Queue or steer

DSH's "sending while busy" has exactly two behaviours:

| `mode` | Behaviour |
| --- | --- |
| `queue` (default) | Wait for the current turn, then deliver as a new turn |
| `steer` | Insert into the current turn; the model sees it at the next step |

```js
dsh_followup({ worker: "w1", message: "Only touch files under src from here", mode: "steer" })
```

Two measured facts:

1. **`steer` does not interrupt a running tool call.** A worker inside `sleep 90` only sees the message when that call returns (70s in our test). Stopping it is the UI's cancel action, not a delivery mode.
2. **`steer` does not open a new turn** — the turn number stays the same, so the bridge waits for the *current* turn to end. Waiting for the next one blocks until the timeout.

`dsh_task` refuses a running session unless `mode: "steer"` is given, and the error message says so. A steered reply shares the turn with the original task, so the bridge anchors the answer on its own user message rather than the turn's last assistant text.

### Worker decisions in v1.2

1. Workers choose reasonable defaults for reversible details within scope and briefly record assumptions. Set `assumeDefaults: false` to disable that instruction or customize it with `assumptionPolicy`.
2. For unresolved questions across tasks, the lead agent uses the agreed requirements and project evidence to decide.
3. If the choice needs product input, new permissions, a scope change or an irreversible action, the lead agent asks in the original conversation and waits for your reply. DSH still handles its native approvals.

When a worker calls `ask_user_question`, an active `dsh_workflow` wait returns early with `pendingQuestion` on a task or control step. Use the latest question for that workflow and attempt. Send all answers together, then continue waiting on the same workflow.

```js
const { worker, workflowId, operationId, instance } = pendingQuestion
await dsh_answer({ worker, workflowId, operationId, instance, answers: [{ id: "mode", selected: ["Fast"] }] })
await dsh_workflow({ workflowId, timeoutMs: 240000 })
```

Refresh after a withdrawal or a stale answer. Never replay an old choice against a new question. Standalone workers still support `dsh_wait` and `dsh_answer({ worker, answers })`. If the caller has stopped, resume the original conversation to check the workflow. The bridge cannot wake an ended chat. Host-only questions stay with DSH.

## Upgrade notes

**1.2.0 candidate** adds live streams, an orbit inspector, review receipt recovery and manual authorization fixes. After upgrading from 1.1.0 or an earlier preview, restart DSH. Open **Team topology → Codex Hook**. If **Update needed** appears, select **Update hooks**, review and trust both commands in Codex Settings → Hooks or `/hooks`, then start a new chat. The update keeps project roles, modes and task history. A policy check alone cannot verify trust in both hooks.

In manual mode, try “Use DSH to review the code”. Generic agent requests, questions, planning and withdrawn requests should stay outside DSH. New workflows, batches and MCP reruns require a current grant. Manual and strict modes block direct worker dispatch. Off blocks new workflows, batches and reruns while retaining explicitly requested standalone MCP operations. Existing status and cancellation remain available. See [orchestration policy](ORCHESTRATION.md#english).

When upgrading from `0.24.x` or an earlier release candidate, let active tasks finish and back up `workers.json`. Back it up again before a rollback because older versions can overwrite workflow history.

RC6 and RC7 could report `interrupted` when DSH added workspace instructions, runtime context, a skill catalog or time information. This was fixed in RC8. Check the DSH session and file changes before retrying an affected task. The worker may have continued.

- **Dispatch direction.** When standalone dispatch is allowed, Codex and Claude Code can send work to DSH over MCP with `dsh_dispatch`. RC7 removes the reverse tools `codex_dispatch` and `claude_dispatch` that launched local CLIs. The plugin ignores their settings. You can remove any manually copied `delegate-to-external-agent` skill.
- **Connections and history.** Keep the port and endpoint file to reuse your existing MCP connection. Use `dsh_wait` to read saved results. Start a new worker if the bridge cannot verify that it created an older session.
- **Task panel.** New installations enable the panel by default. If **Collaboration** is missing from both the sidebar and **More** after upgrading, add `dashboard: true` to the plugin's `config` and reload the plugin.
- **Automatic orchestration.** Routine upgrades keep compatible Codex hooks, but the earlier blanket restriction on native agents requires a hook update. If **Team topology → Codex Hook** shows **Update needed**, check the configuration before updating and review the changed commands in Codex.

## Configuration

```yaml
- insert:
    - id: subagent-bridge
      name: 'dsh-subagent-bridge'
      config:
        port: 47821
        dashboard: true
```

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Master switch; when off, no listener and no endpoint file |
| `port` | `47821` | Loopback port; fixed so the client URL survives restarts |
| `orchestrator.mode` | `auto` | Codex policy. Choose `auto`, `manual`, `strict` or `off`. Automatic activation requires trusted hooks. |
| `dashboard` | `false`, enabled by the bundled patch | Show the owner-only Collaboration view in the DSH sidebar |
| `endpointFile` | `~/.dsh/bridge/endpoint.json` | Where the endpoint and token are written |
| `maxResultChars` | `20000` | Cap on a single result payload (the head is kept) |
| `taskTimeoutSeconds` | `240` | `dsh_task` wait cap (client may override, max 240) |
| `assumeDefaults` | `true` | Append the decide-and-continue instruction |
| `assumptionPolicy` | *(empty)* | Replacement text for the instruction; empty uses the built-in English default |
| `workersFile` | `~/.dsh/bridge/workers.json` | Worker registry (`0600`), written to a temp file and renamed so a crash cannot truncate it |
| `maxHops` | `1` | Legacy compatibility. Zero disables dispatch. Positive values allow dispatch to DSH. |
| `dispatchPerMinute` | `10` | Dispatches allowed per window |
| `dispatchWindowMs` | `60000` | Window length |
| `maxWorkers` | `12` | Global worker cap |
| `workerTtlMs` | `86400000` | Records stop counting once stale |
| `waitTimeoutMs` | `240000` | Default `dsh_wait` timeout |
| `readWaitSeconds` | `45` | Default `dsh_read_result` long-poll |

If the port is busy, the host logs a startup warning and preserves the existing endpoint file.

## Guardrails

**Rate.** `dispatchPerMinute` (default 10) catches bursts and tight retry loops:

```
rate limit: 10 dispatches per 60s reached; retry in 23s
```

**Slots.** 12 workers in one global pool, shared by every working directory. A finished worker keeps its slot until `dsh_close`; records older than 24h stop counting. Blocking `dsh_task` calls are registered but do not consume a slot.

**Workspaces.** `workspaceRegistry.create` dedupes by canonical path only, so several projects may share one title. A create whose title already names a different directory is refused instead: the worker stays ungrouped and the result carries `workspace: { skipped: true, reason: 'duplicate-title', title, existingPath, path }`. Reusing the project that owns the directory is unaffected.

**Persistence.** `workers.json` keeps the registry and each turn's baseline: workers survive a restart, finished ones replay their cached answer, cold sessions report `offline`, and the retention target is 200 records. Active work and unresolved worktrees can exceed that target.

**Security.** Loopback only; every request needs the token in the path or a bearer header, compared in constant time; the token is generated once and persisted. Holding the endpoint file is equivalent to being able to send messages to sessions — keep its `0600`/`0700` permissions. DSH's own sandbox and approval rules still apply to anything delivered.

## How it works

```
Codex / any MCP client
  │  POST /mcp/<token>   JSON-RPC (stateless, single JSON response)
  ▼
dsh-subagent-bridge (inside the host process)
  · node:http on 127.0.0.1:47821
  · initialize / tools/list / tools/call / ping
  · sessionController.prompt({ sessionId, requestId, mode, content })
  · sessions.get(id).snapshotEvents() to read text back
```

The protocol is a stateless subset of streamable HTTP: each POST returns one `application/json` body and nothing is pushed, so results are collected by long polling. The server stops waiting the moment the client disconnects.

## Optional skill

Automatic orchestration uses MCP and Codex hooks without requiring a personal skill. For skill-based delegation, the repository includes `deepseek-worker`.

```bash
mkdir -p ~/.codex/skills && cp -R skills/deepseek-worker ~/.codex/skills/
```

## Compatibility

- DSH `^0.2.1-0 || ^0.3.0-rc.1` (`engines.dsh`).
- MCP protocol versions `2025-06-18`, `2025-03-26`, `2024-11-05`; unknown versions fall back to the newest.
- Model selection is scoped to a worker. The 0.2 adapter depends on the host’s `selectForNextRequest` method. The 0.3 adapter uses `agent.model.select`. If the only available selector saves profile defaults, routing stops.

## Reliability and recovery

- Every prompt records its session and request ID before dispatch. A lost response is reported as an unknown outcome; inspect `dsh_list_workers` and the existing session before retrying. Explicit refusals restore the previous worker state and do not consume a new slot.
- Closing releases a slot. A follow-up can reopen the worker after capacity checks; a close during preparation prevents that pending prompt from being sent.
- Cancelling `dsh_task` cancels its wait, not necessarily the Host's ongoing turn. Use `dsh_wait` to inspect the existing task rather than dispatching it again.
- Result cursors cannot read assistant text before this bridge's first dispatch to the session. Later cursors can still revisit earlier bridge-dispatched results.

## Development

Use `X.Y.Z-rc.N` for release candidates. Start N at 1 and increment it for each candidate under the npm `next` tag. After acceptance, publish `X.Y.Z` under `latest`. The compatibility matrix lists DSH host versions.

Run `npm run pack:release` to create the archive in `output/`. Each build stamps the server, client and manifest with the same content ID. After installing in the default desktop profile, run `npm run verify:install` from this checkout. If the MCP handshake reports a different or missing `buildId`, quit and reopen DSH and check again. Studio checks the client against the server and installation when you open or refresh a page.

After `npm run test:compat`, keep both archives in `output/` and run `node integration/upgrade.mjs 0.24.0` to exercise in-process upgrade, reload, rollback and uninstall in a temporary repository directory.

Use Node.js 22.18+ or 24 for development. Some tests import TypeScript modules directly. `npm run build` type-checks the server and UI in strict mode, compiles the server to ESM and bundles Studio with Vite. Both `npm test` and `npm run pack:release` run this build first. DSH loads the compiled JavaScript, so users need no compiler.

```bash
npm ci --ignore-scripts
npm run check:i18n
npm run check:ui
npm test
npm run test:studio
npm run test:compat
npm run test:codex
```

Run `npm run check:i18n` to check the Studio catalog, plugin metadata and diagnostic placeholders. Put interface text in `ui/i18n/index.ts`. For a bridge error, add a stable code and English fallback in `shared/diagnostics.ts` and the matching Chinese template in `ui/i18n/index.ts`. Leave provider messages and user content untouched.

Start with the [Studio directory guide](docs/frontend.md) when changing the UI. Run `npm run check:ui` to check file names, page boundaries and CSS Module references.

Studio shares the host's React runtime. Its [shadcn/ui](https://ui.shadcn.com/) components use Base UI, Lucide and prefixed Tailwind CSS utilities without Preflight. Canvas effects and responsive layout stay in CSS Modules. The client loads from one script with an 88 KiB gzip target and a 96 KiB CI limit. The plugin requires no extra packages at installation.

`npm run test:studio` uses installed Chrome in headless mode with offline fixtures. It checks all four pages, project search, model roles, keyboard controls, theme and language changes, and stable node positions at three widths.

`npm test` exercises the bridge and the MCP tool contract. A regression test limits the default `dsh_list_workers` response to 42 KiB for 50 simulated workers with short replies and usage counters. It measures UTF-8 bytes as a proxy for token cost.

`npm run test:compat` installs isolated DSH test packages under `node_modules`. It runs a Hook, loopback MCP, fallback, independent review and revision with session and model components from 0.2.1-rc.5, 0.2.2-rc.5 and 0.3.0-rc.1 through rc.3. Desktop transport and provider replies are simulated. No model account is required. The optional `npm run test:codex` requires the local Codex CLI. It checks installation, trust status and removal in an isolated user directory.

GitHub Actions runs `tests (22)` and `tests (24)` on pull requests, pushes to `main` and `v*` tags. Both jobs test the extracted package. Node 24 also runs the DSH compatibility suite. To check a proposed tag locally, run `RELEASE_TAG=vX.Y.Z npm run pack:release` with the version in `package.json`. CI checks the tag and archive before manual publication. It never publishes to npm.

```text
server/index.ts     DSH plugin entry and lifecycle
server/             MCP, orchestration, sessions, routing and Codex hooks
ui/                 React components, canvas, timeline and synchronization
shared/             Shared TypeScript contracts and dependency traversal
integration/        Build, packaging and compatibility checks
lib/                Compiled server (generated)
dist/client.js      Studio client (generated)
```

Tests cover the MCP contract, concurrent dispatch, questions, manual takeover, routing, cancellation, recovery, upgrades and port conflicts.

## Related

| Plugin | Description |
| --- | --- |
| **dsh-subagent-bridge** (this repo) | Send tasks to DSH workers over MCP and review the results in the calling agent |
| [dsh-predict](https://github.com/Dogtiti/dsh-predict) | Predicts the next instruction as placeholder text; `Tab` accepts |
| [dsh-input-history](https://github.com/Dogtiti/dsh-input-history) | `↑` / `↓` in the composer to recall previous messages |
| [dsh-quota-meter](https://github.com/Dogtiti/dsh-quota-meter) | Provider quota next to the model picker |
| [dsh-provider-icons](https://github.com/Dogtiti/dsh-provider-icons) | Provider logos next to model names |

## License

MIT © [Dogtiti](https://github.com/Dogtiti)
