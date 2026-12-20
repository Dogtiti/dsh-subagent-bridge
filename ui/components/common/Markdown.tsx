import type { ComponentType, ReactNode } from 'react'
import { t } from '@/i18n'
import s from './markdown.module.css'

// Host primitives live in the packaged factory scope, not in this plugin's
// dependency graph. Ask synchronously on every render and treat any failure as
// "old host": a missing package must render the fallback instead of throwing.
declare const require: ((id: string) => any) | undefined
const PRIMITIVES = '@deepseek-ai/dsh-client-ui-primitives/client'
function host(): ComponentType<Record<string, unknown>> | null {
  try {
    return require?.(PRIMITIVES)?.MarkdownText ?? null
  } catch {
    return null
  }
}

type Block =
  { kind: 'p'; lines: string[] } | { kind: 'ul' | 'ol'; items: string[] } | { kind: 'code'; lines: string[] }
const fence = /^\s*```/
const bullet = /^\s*[-*+]\s+(.*)$/
const numbered = /^\s*\d+[.)]\s+(.*)$/
const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/
const quote = /^\s*>\s?(.*)$/
// Images are the only resource the host renderer would fetch from untrusted
// task output, so they stay plain text. Links and tag-like inline text are fine.
const image = /!\[/

function blocks(text: string): Block[] {
  const out: Block[] = []
  let code = false,
    list: (Block & { kind: 'ul' | 'ol' }) | undefined
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (fence.test(line)) {
      code = !code
      list = undefined
      continue
    }
    if (code) {
      const last = out.at(-1)
      if (last?.kind === 'code') last.lines.push(line)
      else out.push({ kind: 'code', lines: [line] })
      continue
    }
    const item = line.match(bullet) ?? line.match(numbered)
    if (item) {
      const kind = bullet.test(line) ? 'ul' : 'ol'
      if (list?.kind !== kind) out.push((list = { kind, items: [] }))
      list.items.push(item[1])
      continue
    }
    list = undefined
    const head = line.match(heading)?.[1]
    if (head) {
      out.push({ kind: 'p', lines: [head] })
      continue
    }
    const last = out.at(-1)
    if (!line.trim()) {
      if (last) out.push({ kind: 'p', lines: [] })
      continue
    }
    const body = line.replace(quote, '$1')
    if (last?.kind === 'p') last.lines.push(body)
    else out.push({ kind: 'p', lines: [body] })
  }
  return out.filter((block) => block.kind !== 'p' || block.lines.length)
}

// Bold, inline code and [label](destination): labels only, no navigation, no
// HTML. Tag-like text such as <div> is ordinary text and stays readable.
function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\*\*(?=\S)[\s\S]*?\S\*\*|__(?=\S)[\s\S]*?\S__)|`([^`]+)`|\[([^\]\n]+)\]\(([^)\s]*)\)/g
  let index = 0
  for (const match of text.matchAll(pattern)) {
    const at = match.index
    if (at > index) nodes.push(text.slice(index, at))
    if (match[1]) {
      nodes.push(<strong key={at}>{inline(match[1].slice(2, -2))}</strong>)
    } else if (match[2] !== undefined) {
      nodes.push(<code key={at}>{match[2]}</code>)
    } else if (match[4]) {
      nodes.push(
        <span key={at} title={match[4]}>
          {match[3]}
        </span>,
      )
    } else nodes.push(match[3])
    index = at + match[0].length
  }
  nodes.push(text.slice(index))
  return nodes
}

function flow(text: string) {
  const list = blocks(text)
  if (!list.length) return <p>{text}</p>
  return list.map((block, i) => {
    if (block.kind === 'code')
      return (
        <pre key={i}>
          <code>{block.lines.join('\n')}</code>
        </pre>
      )
    if (block.kind === 'p') return <p key={i}>{inline(block.lines.join('\n'))}</p>
    const List = block.kind
    return (
      <List key={i}>
        {block.items.map((item, j) => (
          <li key={j}>{inline(item)}</li>
        ))}
      </List>
    )
  })
}

// Some review receipts contain a whole report on one line. Preserve inline
// code and emphasize only labels already present in the reviewer's prose.
function paragraphs(text: string) {
  return text
    .replace(/`[^`]*`|[。！？；]|[.!?;](?=\s+[A-Z])/g, (part) => (part.length === 1 ? part + '\n' : part))
    .split('\n')
    .filter(Boolean)
    .map((line, i) => <p key={i}>{inline(line.replace(/^(\s*)(\p{L}[\p{L} ]{1,18}[:：])/u, '$1**$2**'))}</p>)
}

/** Untrusted task output for the drawer. Unsafe shapes never reach the host renderer. */
export function Markdown({ text, review }: { text: string; review?: boolean }) {
  const prose =
    review && text.length > 160 && !/[\r\n\[]|\*\*|<\w|``|__|^\s*(?:#|[-+*>]|\d+[.)]\s)/.test(text)
  const Renderer = !prose && typeof text === 'string' && text.trim() && !image.test(text) ? host() : null
  if (!Renderer)
    return (
      <div className={s.md} data-markdown="fallback">
        {prose ? paragraphs(text) : flow(text)}
      </div>
    )
  const code = {
    copyLabel: t('copyCode'),
    copiedLabel: t('copiedCode'),
    toolbarLabels: { codeLabel: t('codeBlock'), wrapLabel: t('wrapCode'), unwrapLabel: t('unwrapCode') },
  }
  return (
    <div className={s.md} data-markdown="host">
      <Renderer text={text} variant="compact" labels={{ code, footnotes: t('footnotes') }} />
    </div>
  )
}
