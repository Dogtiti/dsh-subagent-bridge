import { readFileSync, readdirSync } from 'node:fs'
import { posix as path } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const pages = { collaboration: 'Space', tasks: 'Tasks', topology: 'Topology', insights: 'Insights' }
const layers = {
  client: ['app', 'ui', 'services', 'i18n', 'styles'],
  app: ['context', 'features', 'ui', 'common', 'services', 'lib', 'i18n', 'styles'],
  context: ['services'],
  features: ['context', 'common', 'ui', 'services', 'graphics', 'lib', 'i18n', 'styles'],
  common: ['context', 'ui', 'lib', 'i18n', 'styles'],
  ui: ['lib', 'i18n', 'styles'],
  graphics: ['lib', 'styles'],
  services: ['lib', 'i18n'],
  lib: ['i18n'],
  i18n: [],
  styles: [],
}

function layer(file) {
  if (file === 'client.tsx') return 'client'
  if (file === 'app/context.ts') return 'context'
  const [dir, sub] = file.split('/')
  return dir === 'components' ? sub : dir
}

function validName(file) {
  if (['client.tsx', 'styles/tailwind.css', 'components/ui/LICENSE'].includes(file)) return true
  if (!/^(app|components\/(common|ui)|features\/[^/]+|graphics|i18n|lib|services|styles)\//.test(file)) return false
  const name = path.basename(file)
  if (layer(file) === 'features') {
    const [, feature, sub] = file.split('/')
    if (!Object.hasOwn(pages, feature)) return false
    if (name.endsWith('.tsx') && sub !== 'components' && sub !== pages[feature] + '.tsx') return false
  }
  if (file.includes('/hooks/')) return /^use[A-Z]\w*\.ts$/.test(name)
  if (name.endsWith('.tsx')) return /^(app|features|components)\//.test(file) && /^[A-Z][a-zA-Z0-9]*\.tsx$/.test(name)
  return !/^use[A-Z]/.test(name) && /^[a-z][a-zA-Z0-9]*\.(ts|module\.css)$/.test(name)
}

// Match the Vite alias, extensionless imports and Node's .js specifiers for TS.
function resolve(files, from, specifier) {
  const source = specifier.split(/[?#]/)[0]
  const target = source.startsWith('@/') ? path.normalize(source.slice(2)) : path.join(path.dirname(from), source)
  const stem = target.replace(/\.js$/, '')
  return [target, stem + '.ts', stem + '.tsx', stem + '/index.ts'].find(p => files.has(p)) ?? target
}

function allowed(from, to) {
  const a = layer(from), b = layer(to)
  if (to.startsWith('../shared/')) return true
  if (to.startsWith('../') || to.startsWith('/') || b === 'client') return false
  if (a !== b && !layers[a]?.includes(b)) return false
  if (b !== 'features') return true
  if (a === 'app') return /^features\/[^/]+\/index\.ts$/.test(to)
  return from.split('/')[1] === to.split('/')[1]
}

export function checkUI(files) {
  const errors = []
  const modules = new Map(), styles = new Map(), references = new Map()
  const sources = new Map()
  for (const required of ['client.tsx', ...Object.keys(pages).map(f => 'features/' + f + '/index.ts')]) {
    if (!files.has(required)) errors.push('Missing entry ' + required)
  }
  for (const [file, source] of files) {
    if (!validName(file)) errors.push('Invalid UI path or name: ' + file)
    if (file.endsWith('.css')) {
      const css = source.replace(/\/\*[\s\S]*?\*\//g, '')
      if (file === 'styles/tailwind.css') continue
      if (/@import\b|:global\b|\bcomposes\s*:/.test(css)) errors.push(file + ': keep CSS Modules local')
      const name = path.basename(file)
      if (modules.has(name)) errors.push('Duplicate CSS module: ' + file + ' and ' + modules.get(name))
      modules.set(name, file)
      // Local classes are simple identifiers. Ignore decimal values and declarations.
      const selectors = [...css.matchAll(/([^{}]+)\{/g)].map(m => m[1]).join(' ')
      styles.set(file, new Set([...selectors.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map(m => m[1])))
      references.set(file, new Set())
    } else if (/\.tsx?$/.test(file)) {
      sources.set(file, ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true))
    }
  }

  // Bind imports within each source, so callbacks shadowing a style alias are harmless.
  const options = { noLib: true, noResolve: true, jsx: ts.JsxEmit.ReactJSX }
  const program = ts.createProgram([...sources.keys()], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: file => sources.get(file),
  })
  const checker = program.getTypeChecker()
  for (const [file, source] of sources) {
    const aliases = new Map()
    function report(node, issue) {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
      errors.push(file + ':' + line + ' ' + issue)
    }
    function dependency(spec, binding) {
      // The optional host Markdown renderer uses require(CONSTANT).
      if (ts.isIdentifier(spec)) {
        const def = checker.getSymbolAtLocation(spec)?.valueDeclaration
        if (def && ts.isVariableDeclaration(def) && (def.parent.flags & ts.NodeFlags.Const) && def.initializer)
          spec = def.initializer
      }
      if (!ts.isStringLiteralLike(spec)) return report(spec, 'Use a literal import path')
      const id = spec.text
      if (id.startsWith('/')) return report(spec, 'Use a relative path or @/')
      if (!/^(?:\.|@\/)/.test(id)) return
      const to = resolve(files, file, id)
      if (!allowed(file, to)) report(spec, 'Forbidden dependency on ' + to)
      if (styles.has(to)) {
        if (!binding) report(spec, 'Use a default CSS Module import')
        else aliases.set(checker.getSymbolAtLocation(binding), to)
      }
    }
    function visit(node) {
      if (ts.isImportDeclaration(node)) dependency(node.moduleSpecifier, node.importClause?.name)
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) dependency(node.moduleSpecifier)
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) dependency(node.argument.literal)
      if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
        dependency(node.moduleReference.expression)
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require'))
          dependency(node.arguments[0] ?? node)
        const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee
        if (ts.isIdentifier(name) && name.text === 'fetch' && !['services', 'client'].includes(layer(file)))
          report(node, 'Move network access to services')
      }
      if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) &&
          aliases.has(checker.getSymbolAtLocation(node.expression))) report(node, 'Use styles.className for CSS Modules')
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        const css = aliases.get(checker.getSymbolAtLocation(node.expression))
        if (css) {
          if (!styles.get(css).has(node.name.text)) report(node, 'Unknown class ' + node.name.text + ' in ' + css)
          references.get(css).add(node.name.text)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  for (const [file, names] of styles) {
    for (const name of names) if (!references.get(file).has(name)) errors.push(file + ': unused local class .' + name)
  }
  return errors
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = new URL('../ui/', import.meta.url)
  const files = new Map()
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name === '.DS_Store') continue
    const file = path.relative(fileURLToPath(dir), path.join(entry.parentPath, entry.name))
    files.set(file, readFileSync(new URL(file, dir), 'utf8'))
  }
  const errors = checkUI(files)
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  } else console.log('Studio architecture passed for ' + files.size + ' files')
}
