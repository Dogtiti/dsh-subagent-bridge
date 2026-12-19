export type QuotaWindow = { id: string; usedPercent: number }

// The optional quota plugin may be absent or unconfigured.
export async function readQuota(provider: string, signal: AbortSignal): Promise<QuotaWindow[]> {
  try {
    const response = await fetch('api/usage-panel?provider=' + encodeURIComponent(provider), { signal })
    const data = response.ok && (await response.json())
    return data.configured && data.windows?.length ? data.windows : []
  } catch {
    return []
  }
}
