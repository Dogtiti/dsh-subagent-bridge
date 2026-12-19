import { Tooltip } from './components/tooltip'
import { Button, Segments } from './components/controls'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { type Runtime, request, asIssue } from './runtime'
import { Context, Icon, useFailure, type Target } from './shared'
import { t } from './i18n.js'
import { Space, type SpaceData } from './Space'
import { Tasks, Drawer, type Board } from './Tasks'
import { Topology } from './Topology'
import { Insights, type Report } from './Insights'
import s from './studio.module.css'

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
  const go = (id: string) => {
    pick(id)
    detail(undefined)
    setPage('space')
  }
  return (
    <Context.Provider value={{ host, dark, lang, revision, go, detail }}>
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
          <Space data={data.space} pick={pick} />
        )}
        {page === 'tasks' && data.tasks && <Tasks board={data.tasks} />}
        {data.roles && <Topology projects={data.roles.projects} visible={page === 'roles'} />}
        {page === 'usage' && data.usage && <Insights report={data.usage} />}
        {target && <Drawer target={target} close={() => detail(undefined)} inSpace={page === 'space'} />}
      </div>
    </Context.Provider>
  )
}
