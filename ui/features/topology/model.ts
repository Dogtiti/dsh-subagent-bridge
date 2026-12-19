export const types = ['coding', 'ui', 'documentation', 'review', 'complex', 'research']

export type Candidate = { model: string; reasoningEffort?: string }
export type Route = { pool: Candidate[]; fallback: Candidate[]; strategy: 'random' | 'round_robin' }
type Entry = string | Candidate
type Spec = Entry | Entry[] | { pool: Entry[]; fallback?: Entry[]; strategy?: Route['strategy'] }
export type Profile = {
  planner: 'caller' | Candidate
  executor?: Route
  routes: Record<string, Route>
  mode: string
  concurrency: number
  maxRevisions: number
  independentReview: boolean
  escalate: boolean
}
export type Policy = Omit<Profile, 'planner' | 'executor' | 'routes'> & {
  planner?: Entry
  executor?: Spec
  routes: Record<string, Spec>
}

const candidate = (c: Entry) => (typeof c === 'string' ? { model: c } : c)
export function normalize(spec?: Spec): Route {
  const r = !spec
    ? { pool: [] }
    : Array.isArray(spec)
      ? { pool: spec }
      : typeof spec === 'object' && 'pool' in spec
        ? spec
        : { pool: [spec] }
  return {
    pool: r.pool.map(candidate),
    fallback: (r.fallback ?? []).map(candidate),
    strategy: r.strategy ?? 'round_robin',
  }
}
export function profile(p: Policy): Profile {
  return {
    ...p,
    planner: !p.planner || p.planner === 'caller' ? 'caller' : candidate(p.planner),
    executor: p.executor ? normalize(p.executor) : undefined,
    routes: Object.fromEntries(Object.entries(p.routes).map(([k, v]) => [k, normalize(v)])),
  }
}
