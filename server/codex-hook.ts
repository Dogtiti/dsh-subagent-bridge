type Config = { endpointFile: string; workersFile: string; defaultMode?: string }
type HookEvent = { hook_event_name: string; cwd?: string; session_id?: string; prompt?: string; tool_name?: string; tool_input?: { command?: string; cwd?: string; manualGrant?: string } }
type Policy = { mode: string; configured: boolean }

// Copied as a standalone, content-addressed ES module. Keep dependencies built-in.
// Never send the user's prompt, command, session, or transcript to the policy endpoint.
import { createHash, randomBytes } from 'node:crypto'
import { readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { request } from 'node:http'

const modes = ['auto', 'manual', 'off', 'strict']

async function probe(config: Config, cwd: string, hook: string) {
  const { port, token } = JSON.parse(await readFile(config.endpointFile, 'utf8'))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9_-]{32,}$/.test(token)) throw new Error()
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'dsh_policy', arguments: { cwd, hook } },
  })
  // Fixed loopback destination. No URL from a message, redirect, or shell command.
  const response = await new Promise<string>((done, fail) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(1250),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('error', fail)
        res.on('data', (chunk) => {
          data += chunk
          if (data.length > 8192) res.destroy(new Error())
        })
        res.on('end', () => (res.statusCode === 200 ? done(data) : fail(new Error())))
      },
    )
    req.on('error', fail)
    req.end(body)
  })
  const reply = JSON.parse(response)
  if (reply.result?.isError || reply.id !== 1) throw new Error()
  const policy: Policy = JSON.parse(reply.result.content[0].text)
  if (!modes.includes(policy.mode) || typeof policy.configured !== 'boolean') throw new Error()
  return policy
}

async function offlineMode(config: Config, cwd: string) {
  let prefs: Record<string, { mode: string }> | undefined
  try {
    prefs = JSON.parse(await readFile(config.workersFile, 'utf8')).preferences
  } catch {}
  let dir = resolve(cwd)
  while (true) {
    if (prefs?.[dir] && modes.includes(prefs[dir].mode)) return prefs[dir].mode
    if (dirname(dir) === dir) break
    dir = dirname(dir)
  }
  return prefs?.['*']?.mode ?? config.defaultMode ?? 'auto'
}

// An intentionally small set of inspection commands for the planner, not a shell parser.
// Builds, tests, arbitrary scripts, redirection and pipelines belong to DSH in strict mode.
function inspection(command: unknown) {
  if (typeof command !== 'string' || !/^[a-zA-Z0-9_.:/ @,+-]+$/.test(command)) return false
  const [bin, ...args] = command.trim().split(/ +/)
  if (['pwd', 'ls', 'cat', 'head', 'tail', 'wc'].includes(bin)) return true
  if (bin === 'rg')
    return args.every((a) => !a.startsWith('--pre') && !a.startsWith('-z') && !a.startsWith('--search-zip'))
  return (
    bin === 'git' &&
    ['status', 'diff', 'log', 'show', 'ls-files', 'rev-parse'].includes(args[0]) &&
    args.every((a) => !a.startsWith('--output') && !a.startsWith('--ext-diff') && !a.startsWith('--textconv'))
  )
}

function strictCheck(event: HookEvent, online: boolean) {
  const tool = event.tool_name ?? ''
  if (tool === 'Bash' && inspection(event.tool_input?.command)) return {}
  if (
    !['Bash', 'apply_patch', 'Edit', 'Write', 'spawn_agent', 'Agent'].includes(tool) &&
    !/^mcp__.+__dsh_(?:spawn|task|dispatch|batch|followup)$/.test(tool)
  )
    return {}
  const reason = online
    ? 'DSH strict mode requires dsh_orchestrate and dsh_workflow for execution. Keep inspection read-only. Delegate builds, tests and edits to DSH.'
    : 'DSH strict mode is active but the local bridge is unavailable. Report the blocker and reconnect DSH before execution.'
  return {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }
}

// A request for agents, a mention of DSH, or a quoted instruction is not activation.
function requested(prompt: string) {
  const text = prompt.trim()
  if (/[?？]|(?:不要(?:再)?(?:使用|用|调用|走|启用)?|不用|别用|禁用|取消|停止|关闭|不使用|不调用|不需要|无需|禁止|不走|不启用|不允许|不通过|不想用|不准|不再用)\s*(?:DSH|编排模式)|\b(?:no|not|never|without|stop|don't|disable)\b.*\bdsh\b/i.test(text)) return false
  return /^(?:(?:我希望你|请你|请|帮我|麻烦你|现在)\s*){0,3}(?:(?:使用|用|启用|调用|通过|开启|走)\s*(?:DSH(?![\w-])|编排模式)|编排模式(?:$|[\s:：,，])|(?:please\s+)?(?:use|invoke|enable)\s+DSH\b)/i.test(text)
}

// Only a digest is stored locally. Bind a single launch to the session and
// project. A new prompt revokes an unused grant even if the mode changed.
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const grantPath = (config: Config, slot: string) => config.workersFile + '.manual-' + slot
async function proof(cwd: string, grant: string) {
  return hash(JSON.stringify([await realpath(cwd), grant]))
}

// Serialize consumers within the bridge. Unlink also excludes another process.
const consuming = new Set<string>()
export async function manualGrantValid(config: Config, cwd: string, grant: unknown, session?: string) {
  if (typeof grant !== 'string' || !/^[a-f0-9]{64}\.[a-f0-9]{48}$/.test(grant) || !cwd) return false
  const slot = grant.slice(0, 64)
  if (session !== undefined && slot !== hash(session)) return false
  const path = grantPath(config, slot)
  if (consuming.has(path)) return false
  if (session === undefined) consuming.add(path)
  try {
    const { expires, digest } = JSON.parse(await readFile(path, 'utf8'))
    if (!(Date.now() < expires) || digest !== await proof(cwd, grant)) return false
    // PreToolUse only checks. The bridge consumes before creating the workflow.
    if (session === undefined) await unlink(path)
    return true
  } catch {
    return false
  } finally {
    if (session === undefined) consuming.delete(path)
  }
}

export async function runHook(config: Config, event: HookEvent) {
  const hook = event.hook_event_name
  if (!['UserPromptSubmit', 'PreToolUse'].includes(hook)) return {}
  const cwd = typeof event.cwd === 'string' && event.cwd ? event.cwd : process.cwd()
  let policy
  try {
    policy = await probe(config, cwd, hook)
  } catch {}
  const mode = policy?.mode ?? (await offlineMode(config, cwd))
  const session = event.session_id
  const path = session && grantPath(config, hash(session))
  if (hook === 'UserPromptSubmit' && path) {
    try { await unlink(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  if (mode === 'off') return {}
  let manual = ''
  if (mode === 'manual') {
    if (hook === 'PreToolUse') {
      const name = event.tool_name ?? ''
      if (!/^mcp__.+__dsh_(?:spawn|task|dispatch|batch|followup|orchestrate)$/.test(name)) return {}
      const input = event.tool_input
      if (session && /__dsh_(?:orchestrate|batch)$/.test(name) &&
          await manualGrantValid(config, input?.cwd || cwd, input?.manualGrant, session)) return {}
      return { hookSpecificOutput: { hookEventName: hook, permissionDecision: 'deny',
        permissionDecisionReason: 'Manual mode requires an explicit DSH request via dsh_orchestrate. Other tools are unaffected.' } }
    }
    if (!session || !path || !requested(event.prompt ?? '')) return {}
    if (policy?.configured) {
      const grant = hash(session) + '.' + randomBytes(24).toString('hex')
      const data = { digest: await proof(cwd, grant), expires: Date.now() + 600000 }
      await writeFile(path, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
      manual = 'For this request only, pass manualGrant=' + grant + ' to dsh_orchestrate using the current directory. Never include it in tasks.'
    }
  }
  if (hook === 'PreToolUse') return mode === 'strict' ? strictCheck(event, !!policy) : {}
  const rules: Record<string, string> = {
    manual,
    auto: 'Automatically use DSH orchestration for actionable software development, debugging, tests, code review and project documentation requests, including implementation follow-ups. Respect an explicit opt-out. Do not require a trigger phrase.',
    strict:
      'DSH orchestration is required for all development tasks. No direct edits, builds, test execution or native delegation. Use simple read-only inspection commands for planning. Delegate verification commands through DSH and check the evidence.',
  }
  const context = [
    'Codex DSH hook (' + mode + '). ' + rules[mode],
    'Answer ordinary questions and planning-only requests directly. Do not assume permission to implement. For ongoing work reuse the active workflowId and respect stop requests.',
    policy?.configured
      ? 'For orchestration read dsh_policy for the absolute project root. Follow its planner and task types (coding, ui, documentation, review, research, complex). Use dsh_orchestrate and dsh_workflow. Verify results. Only DSH workflow tasks must use DSH executors. Outside DSH, native delegation is unaffected. If the DSH tools are missing, report the connection issue.'
      : 'If orchestration applies, report the blocker before execution. ' +
        (policy
          ? 'In the DSH sidebar, open Collaboration → Team topology and choose a default execution model.'
          : 'The local DSH bridge is offline. Reconnect DSH.'),
  ].join(' ')
  return { hookSpecificOutput: { hookEventName: hook, additionalContext: context } }
}

export async function main(config: Config) {
  let data = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) data += chunk
  const result = await runHook(config, JSON.parse(data))
  process.stdout.write(JSON.stringify(result) + '\n')
}
