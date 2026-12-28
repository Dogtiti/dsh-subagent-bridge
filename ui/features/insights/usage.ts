type Usage = {
  model: string
  root?: string
  cacheReadTokens: number
  cacheWriteTokens: number
  inputTokens: number
  outputTokens: number
  count: number
  totalTokens: number
  durationMs: number
  estimatedCost: number | null
  pricedSubtotal?: number
  unpriced: number
}
export type Report = {
  stats?: {
    accepted: number
    firstPass: number
    revisions: number
    reviews: number
    recovered: number
    fallbacks: number
    replayHits: number
    compact?: { count: number; fullBytes: number; sentBytes: number }
  }
  priced: boolean
  usage: {
    groups: Usage[]
    currency: string
    today: number | null
    todayUnpriced: number
    todayPricedSubtotal?: number
    dailyBudget?: number
  }
}
type Bucket = {
  model: string
  root?: string
  read: number
  input: number
  output: number
  total: number
  count: number
  time: number
  cost: number
  unpriced: number
}
function bucket(model: string, root?: string): Bucket {
  return { model, root, read: 0, input: 0, output: 0, total: 0, count: 0, time: 0, cost: 0, unpriced: 0 }
}
export function summarize(groups: Usage[]) {
  const rows = new Map<string, Bucket>(),
    grand = bucket(''),
    models = new Map<string, number>()
  for (const g of groups) {
    const key = JSON.stringify([g.model, g.root])
    const row = rows.get(key) ?? bucket(g.model, g.root)
    rows.set(key, row)
    models.set(g.model, (models.get(g.model) || 0) + g.totalTokens)
    for (const to of [row, grand]) {
      to.count += g.count
      to.time += g.durationMs
      to.total += g.totalTokens
      to.read += g.cacheReadTokens
      to.input += g.inputTokens + g.cacheWriteTokens
      to.output += g.outputTokens
      to.cost += g.estimatedCost ?? g.pricedSubtotal ?? 0
      to.unpriced += g.unpriced
    }
  }
  return {
    grand,
    rows: [...rows.values()].sort((a, b) => b.total - a.total),
    models: [...models].sort((a, b) => b[1] - a[1]),
  }
}
