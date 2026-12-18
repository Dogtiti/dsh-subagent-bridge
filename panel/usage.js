import { locale, setText, t } from './subagent-bridge?asset=i18n.js'
import { msg, $, el, typeName, duration, number, money, folder } from './subagent-bridge?asset=common.js'

function cell(title, subtitle, tooltip) {
  const node = el('span')
  if (typeof title === 'string') node.title = title
  node.append(el('strong', title))
  if (subtitle) {
    const detail = el('small', subtitle)
    if (tooltip) detail.title = tooltip
    node.append(detail)
  }
  return node
}
function row(items, header = false) {
  const r = el('div')
  r.className = header ? 'row labels' : 'row'
  r.append(...items.map((n) => (n instanceof Node ? n : el('span', n))))
  return r
}
function renderShares(groups) {
  const totals = new Map()
  let total = 0
  for (const { model, totalTokens } of groups) {
    if (!(totalTokens > 0)) continue
    totals.set(model, (totals.get(model) || 0) + totalTokens)
    total += totalTokens
  }
  const models = [...totals].sort((a, b) => b[1] - a[1])
  const colors = ['blue', 'mint', 'violet', 'amber', 'rose', 'muted']
  if (models.length > colors.length) {
    const rest = models.splice(colors.length - 1)
    models.push([null, rest.reduce((sum, [, n]) => sum + n, 0)])
  }
  const shares = $('shares')
  shares.replaceChildren()
  if (!total) shares.append(el('small', msg('noTokens')))
  let start = 0
  const stops = []
  for (const [i, [model, tokens]] of models.entries()) {
    const color = 'var(--' + colors[i] + ')'
    const percent = (tokens / total) * 100
    stops.push(color + ' ' + start + '% ' + (start + percent) + '%')
    start += percent
    const item = el('div', null, 'share')
    item.style.setProperty('--swatch', color)
    const name = model === null ? msg('otherModels') : model === '(unknown)' ? msg('unknownModel') : model
    const label = el('span', name)
    if (model) label.title = model
    item.append(label, el('small', () => number(tokens)), el('strong', percent < .1 ? '<0.1%' : +percent.toFixed(1) + '%'))
    shares.append(item)
  }
  $('shareRing').style.background = total ? 'conic-gradient(' + stops.join(',') + ')' : ''
  setText($('tokenTotal'), () => {
    $('tokenTotal').title = number(total)
    return total.toLocaleString(locale, { notation: 'compact', maximumFractionDigits: 1 })
  })
}

export function update({ usage, priced }) {
  renderShares(usage.groups)
  const unpriced = !usage.today && (!priced || (usage.todayUnpriced > 0 && usage.todayPricedSubtotal == null))
  setText($('daily'), () => money(unpriced ? null : usage.today, usage.currency))
  setText($('pricing'), () =>
    [
      usage.dailyBudget != null && t('budget', money(usage.dailyBudget, usage.currency)),
      usage.todayPricedSubtotal != null && t('subtotal', money(usage.todayPricedSubtotal, usage.currency)),
      usage.todayUnpriced && t('missingPrice', usage.todayUnpriced),
    ]
      .filter(Boolean)
      .join(' · '),
  )
  $('breakdown').replaceChildren(
    row(
      ['modelProject', 'typeCount', 'tokenBreakdown', 'totalTime', 'estimated'].map((key) => msg(key)),
      true,
    ),
  )
  const choices = [
    ...new Set(
      usage.groups.map((g) => g.model.split('/')[0]).filter((p) => /opencode|zai|glm|zhipu|bigmodel/i.test(p)),
    ),
  ]
  $('quotaOptions').hidden = !choices.length
  if (choices.join() !== [...$('provider').options].map((o) => o.value).join())
    $('provider').replaceChildren(...choices.map((p) => new Option(p, p)))
  for (const g of usage.groups)
    $('breakdown').append(
      row([
        cell(g.model === '(unknown)' ? msg('unknownModel') : g.model, folder(g.root || '(default)'), g.root),
        () => (typeName(g.type) ?? '—') + ' × ' + number(g.count),
        cell(
          () => number(g.inputTokens) + ' / ' + number(g.outputTokens),
          () => t('cache', number(g.cacheReadTokens), number(g.cacheWriteTokens)),
        ),
        () => duration(g.durationMs),
        cell(
          () =>
            g.pricedSubtotal != null
              ? t('subtotal', money(g.pricedSubtotal, usage.currency))
              : money(g.estimatedCost, usage.currency),
          g.unpriced ? msg('missingPrice', g.unpriced) : '',
        ),
      ]),
    )
  if (!usage.groups.length) $('breakdown').append(el('div', msg('noUsage'), 'empty'))
}

$('quota').onclick = async () => {
  $('quota').disabled = true
  const provider = $('provider').value
  try {
    const url = new URL('usage-panel', location.href)
    url.searchParams.set('provider', provider)
    const result = await fetch(url)
    const data = result.ok && (await result.json())
    if (!data?.configured || !data.windows?.length) throw new Error()
    setText($('remaining'), () =>
      [
        provider,
        ...data.windows.map((w) =>
          t(
            'remaining',
            t(w.id),
            Number.isFinite(w.usedPercent) ? Math.max(0, 100 - w.usedPercent).toFixed(1) + '%' : '—',
          ),
        ),
      ].join(' · '),
    )
  } catch {
    setText($('remaining'), msg('noQuota'))
  } finally {
    $('quota').disabled = false
  }
}
