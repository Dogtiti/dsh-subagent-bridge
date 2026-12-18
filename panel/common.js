import { diagnostic, locale, setText, t } from './subagent-bridge?asset=i18n.js'

function msg(key, ...args) {
  return () => t(key, ...args)
}
const problem = (e) => () => diagnostic(e.message) || t('requestFailed')
const option = (key, value = key) => {
  const node = new Option('', value)
  setText(node, msg(key))
  return node
}
const $ = (id) => document.getElementById(id)
const el = (tag, text, cls) => {
  const node = document.createElement(tag)
  if (text != null) setText(node, text)
  if (cls) node.className = cls
  return node
}
const button = (label, click, cls) => {
  const b = el('button', label, cls)
  b.type = 'button'
  b.onclick = click
  return b
}
const types = ['coding', 'ui', 'documentation', 'review', 'complex', 'research']
const taskKinds = [...types, 'spawn', 'followup', 'task', 'task-continue', 'dispatch']
const typeName = (key) => (taskKinds.includes(key) ? t(key) : key)
const project = (path) => (path === '(default)' ? msg('defaultProject') : path)
const stageName = (key) => t({ caller: 'main', independent: 'independentReview', review: 'approval' }[key] ?? key)
const phase = (s) => el('span', msg(s), 'phase ' + s)
const duration = (ms) =>
  ms == null
    ? '—'
    : ms < 60000
      ? t('seconds', Math.floor(ms / 1000))
      : t('minutes', Math.floor(ms / 60000), Math.floor((ms % 60000) / 1000))
const number = (value) => value.toLocaleString(locale)
const time = (value) => new Date(value).toLocaleTimeString(locale)
const money = (n, code) =>
  n == null ? t('unpriced') : code + ' ' + n.toLocaleString(locale, { maximumFractionDigits: 6 })
async function request(action, args = {}) {
  const res = await fetch(location.pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-panel': '1' },
    body: JSON.stringify({ action, args }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? '')
  return { data, rev: Number(res.headers.get('x-bridge-rev')), active: res.headers.get('x-bridge-active') === 'true' }
}
async function call(action, args) {
  return (await request(action, args)).data
}
const error = (e) => {
  $('error').hidden = !e
  setText($('error'), e ? problem(e) : '')
}
const folder = (path) => project(path.split(/[\\/]/).filter(Boolean).pop() || path)

function reviewLabel(review) {
  return () =>
    [t(review.verdict === 'revise' ? 'reviewChanges' : 'reviewPassed'), review.task].filter(Boolean).join(' · ')
}

function glyph(path) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS(ns, 'path')
  line.setAttribute('d', path)
  svg.append(line)
  return svg
}

export { msg, problem, option, $, el, button, types, typeName, project, stageName, phase, duration, number, time, money, call, error, folder, reviewLabel, glyph, request }
