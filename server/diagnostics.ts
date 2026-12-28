import { descriptions, type BridgeCode, type Diagnostic } from '../shared/diagnostics.js'

export class BridgeError extends Error {
  readonly diagnostic: Diagnostic

  constructor(code: BridgeCode, ...params: (number | string)[]) {
    super(descriptions[code].replace(/\{(\d+)\}/g, (_, i) => String(params[i])))
    this.diagnostic = params.length ? { code, params } : { code }
  }
}

// Never promote a host or provider error into a trusted bridge diagnostic.
export function diagnosticOf(error: unknown) {
  return error instanceof BridgeError ? error.diagnostic : undefined
}

// Keep arbitrary provider messages, subprocess output and credentials out of
// the registry and RPC replies. Only operator-actionable categories cross over.
export async function hostCall<T>(call: () => Promise<T> | T, code: BridgeCode = 'hostSession'): Promise<T> {
  try { return await call() } catch { throw new BridgeError(code) }
}
