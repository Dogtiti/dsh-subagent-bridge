import { useEffect, useState, useRef, useSyncExternalStore } from 'react'
import { Context, type Target } from './context'
import { request, asIssue, type Runtime } from '@/services/runtime'
import { useFailure } from '@/i18n/hooks/useFailure'
import { t } from '@/i18n'
import { Button, Segments } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import { Tooltip } from '@/components/ui/Tooltip'
import { Space, type SpaceData } from '@/features/collaboration'
import { Tasks, TaskDrawer, type Board } from '@/features/tasks'
import { Topology } from '@/features/topology'
import { Insights, type Report } from '@/features/insights'
import s from '@/styles/studio.module.css'

const pages = { space: 'collaboration', tasks: 'board', roles: 'projects', usage: 'usage' }
type Page = keyof typeof pages
const buildId = 'bridge-source'
type Views = { space: SpaceData; tasks: Board; roles: { projects: string[] }; usage: Report }

export function Studio({ runtime: host }: { runtime: Runtime }) {
  const { lang, dark, status } = useSyncExternalStore(host.subscribe, host.snapshot)
  const [page, setPage] = useState<Page>('space')
  const [flow, pick] = useState<string>()
  const [data, setData] = useState<Partial<Views>>({})
  const [target, detail] = useState<Target>()
  const [revision, bump] = useState(0)
  const [error, fail] = useFailure()
  const [stale, setStale] = useState(false)
  const verify = useRef(true)
  const workflowId = page === 'space' ? flow : undefined
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    verify.current = true
    let busy = false,
      pending = false
    async function read() {
      if (busy) {
        pending = true
        return
      }
      busy = true
      try {
        const checkBuild = verify.current
        verify.current = false
        const result = await request<Views[Page]>(pages[page], { workflowId, checkBuild }, signal)
        if (signal.aborted || host.signal.aborted) return
        if (checkBuild) setStale(result.build !== buildId || result.installed !== buildId)
        if (workflowId && !(result.data as SpaceData).space) {
          pick(undefined)
          return
        }
        setData((prev) => ({ ...prev, [page]: result.data }))
        fail(undefined)
        bump((n) => n + 1)
        host.acknowledge(result)
      } catch (e) {
        if (!signal.aborted) fail(asIssue(e))
      } finally {
        busy = false
        if (pending && !signal.aborted) {
          pending = false
          void read()
        }
      }
    }
    fail(undefined)
    const detach = host.activate(read)
    const abort = () => controller.abort()
    host.signal.addEventListener('abort', abort, { once: true })
    return () => {
      detach()
      abort()
      host.signal.removeEventListener('abort', abort)
    }
  }, [host, page, workflowId])
  const [focus, setFocus] = useState<string>()
  const [jump, jumpTo] = useState<{ key: string; project?: string }>()
  const route = (key: string, project?: string) => {
    jumpTo({ key, project })
    setPage('roles')
  }
  const go = (id: string, key?: string) => {
    setFocus(key)
    pick(id)
    detail(undefined)
    setPage('space')
  }
  return (
    <Context.Provider value={{ host, dark, lang, revision, go, route, detail }}>
      <div className={s.studio} data-studio="" data-build-id={buildId} data-theme={dark ? 'dark' : 'light'} lang={lang}>
        <Tooltip />
        <header className={s.header}>
          <nav aria-label={t('navigation')} className="dsb:min-w-0">
            <Segments
              navigation
              label={t('navigation')}
              value={page}
              items={(Object.keys(pages) as Page[]).map((id) => ({
                id,
                label: (
                  <>
                    <Icon name={id} />
                    {t(id)}
                  </>
                ),
              }))}
              onChange={(id) => {
                setFocus(undefined)
                jumpTo(undefined)
                setPage(id)
                if (id === 'space') pick(undefined)
              }}
            />
          </nav>
          <Button className={s.sync} aria-label={t('refresh')} title={t('refresh') + ' · ' + buildId} onClick={() => {
            verify.current = true
            host.refresh()
          }}>
            <i data-state={error ? 'offline' : status} />
            <span>{error ? t('offline') : t(status)}</span>
            <Icon name="refresh" size={13} />
          </Button>
        </header>
        {stale && <div role="alert" className={s.error}>{t('restart')}</div>}
        {error && (
          <div role="alert" className={s.error}>
            {error} <Button onClick={host.refresh}>{t('retryLoad')}</Button>
          </div>
        )}
        {!data[page] && !error && <div className={s.empty}>{t('reading')}</div>}
        {page === 'space' && data.space && (!flow || flow === data.space.space?.workflowId) && (
          <Space data={data.space} focus={focus} pick={(id) => { setFocus(undefined); pick(id) }} />
        )}
        {page === 'tasks' && data.tasks && <Tasks board={data.tasks} />}
        {data.roles && <Topology jump={jump} projects={data.roles.projects} visible={page === 'roles'} />}
        {page === 'usage' && data.usage && <Insights report={data.usage} />}
        {target && <TaskDrawer target={target} close={() => detail(undefined)} inSpace={page === 'space'} />}
      </div>
    </Context.Provider>
  )
}
