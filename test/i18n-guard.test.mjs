import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, readdir } from 'node:fs/promises'
import ts from 'typescript'
import { decisionCopy } from '../shared/decision-copy.ts'
import { descriptions } from '../shared/diagnostics.ts'
import { messages, translations } from '../ui/i18n/index.ts'

const root = new URL('../', import.meta.url)
const han = /\p{Script=Han}/u
const slots = text => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort()
function pair(key, zh, en) {
  assert.ok(zh?.trim() && en?.trim(), key)
  assert.doesNotMatch(en, han, key)
  assert.deepEqual(slots(zh), slots(en), key)
}

test('Studio copy, bridge diagnostics and DSH plugin metadata have matching translations', async () => {
  for (const [key, [zh, en]] of Object.entries(decisionCopy)) pair(key, zh, en)
  for (const [key, [zh, en]] of Object.entries(messages)) pair(key, zh, en)
  assert.deepEqual(Object.keys(translations).sort(), Object.keys(descriptions).sort())
  for (const [code, en] of Object.entries(descriptions)) pair(code, translations[code], en)
  const meta = async lang => JSON.parse(await readFile(new URL('locale/' + lang + '.json', root), 'utf8')).meta
  const zh = await meta('zh'), en = await meta('en')
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const key of Object.keys(en)) pair('meta.' + key, zh[key], en[key])
})

// Inspect syntax, not file contents. Comments, language recognition regexes,
// test fixtures and text returned by workers are not interface strings.
function audit(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const problems = []
  function report(node, reason) {
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file))
    problems.push(path + ':' + (line + 1) + ':' + (character + 1) + ' ' + reason)
  }
  function checkKey(node) {
    if (ts.isConditionalExpression(node)) {
      checkKey(node.whenTrue)
      checkKey(node.whenFalse)
    } else if (ts.isStringLiteralLike(node) && !Object.hasOwn(messages, node.text)) {
      report(node, 'Unknown translation key ' + node.text)
    }
  }
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't' && node.arguments.length)
      checkKey(node.arguments[0])
    if (ts.isNewExpression(node) && node.arguments?.length && ts.isIdentifier(node.expression) && node.expression.text === 'Error' &&
        ['server/dashboard.ts', 'server/codex-hooks.ts'].includes(path))
      report(node, 'Use a BridgeError code for panel errors')
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) {
      const trigger = path === 'server/prompts.ts' && ts.isVariableDeclaration(node.parent) &&
        node.parent.name.getText() === 'orchestrationTrigger' && node.text === '编排模式'
      const parent = ts.isJsxExpression(node.parent) ? node.parent.parent : node.parent
      const label = ts.isJsxText(node) || ts.isJsxElement(parent) ||
        (ts.isJsxAttribute(parent) && ['title', 'aria-label', 'placeholder', 'alt'].includes(parent.name.getText()))
      if (!trigger && (han.test(node.text) || (label && /\p{L}/u.test(node.text))))
        report(node, 'Move hardcoded copy into the catalog')
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return problems
}

test('only catalogs and the explicit orchestration trigger contain localized literals', async () => {
  const problems = []
  for (const dir of ['server', 'shared', 'ui']) {
    for (const entry of await readdir(new URL(dir + '/', root), { recursive: true })) {
      const path = dir + '/' + entry.replaceAll('\\', '/')
      if (!/\.tsx?$/.test(path) || path === 'ui/i18n/index.ts' || path === 'shared/decision-copy.ts') continue
      problems.push(...audit(path, await readFile(new URL(path, root), 'utf8')))
    }
  }
  assert.equal(problems.length, 0, problems.join('\n'))
})

test('guard rejects hardcoded labels, escaped strings, templates and unknown keys without flagging comments', () => {
  assert.equal(audit('server/foo.ts', 'throw Error("\\u62a5\\u9519")').length, 1)
  assert.deepEqual(audit('server/codex-hooks.ts', 'throw new Error()'), [])
  assert.equal(audit('server/codex-hooks.ts', 'throw new Error("Retry")').length, 1)
  assert.equal(audit('server/prompts.ts', 'throw Error("编排模式")').length, 1)
  assert.equal(audit('ui/Foo.tsx', '<p title="Hello">你好</p>').length, 2)
  assert.equal(audit('ui/Foo.tsx', '<p>{t(ok ? "space" : "missingKey")}</p>').length, 1)
  assert.equal(audit('server/foo.ts', 'const msg = `failure ${id} 出错`').length, 1)
  assert.deepEqual(audit('ui/Foo.tsx', '// 中文\nconst ok = /中文/.test(s); <p>{t("space")}</p>'), [])
  assert.throws(() => pair('test', '你好 {0}', 'Hello {1}'))
})
