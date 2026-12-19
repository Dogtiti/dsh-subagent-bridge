import { createContext, useContext } from 'react'
import type { Runtime } from '@/services/runtime'

export const Context = createContext<{
  host: Runtime
  dark: boolean
  lang: string
  revision: number
  go: (id: string, key?: string) => void
  route: (key: string, project?: string) => void
  detail: (target: Target) => void
}>(null!)
export type Target = { workflowId?: string; operationId?: string }
export const useStudio = () => useContext(Context)
