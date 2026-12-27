import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import { ChartNoAxesCombined, Inbox, Package, RefreshCw, Settings2 } from 'lucide-react'
import '@fontsource-variable/inter'
import './base.css'
import './desk.css'
import './chat.css'
import './pages.css'
import { api, type Dashboard, type Filters } from '../web-api.js'
import { dateTime, errorText, formatNumber, Loading, Notice, time, useFeed } from './shared.js'
import { InboxPage, ShipmentsPage } from './inbox.js'
import { Analytics, MetricsRow } from './analytics.js'
import { Settings } from './settings.js'
import { CustomerChat } from './chat.js'

const navigation = [
  ['inbox', Inbox, 'Inbox'],
  ['shipments', Package, 'Shipments'],
  ['analytics', ChartNoAxesCombined, 'Analytics'],
  ['settings', Settings2, 'Settings'],
] as const

function currentPage() {
  return navigation.find(([id]) => location.hash === '#' + id)?.[0] ?? 'inbox'
}

function Header({page, sync, refresh}: {
  page: ReturnType<typeof currentPage>; sync?: Dashboard['sync']; refresh: () => void
}) {
  const [starting, setStarting] = useState(false)
  const [problem, setProblem] = useState('')
  const syncing = starting || sync?.running
  const connecting = !sync || (syncing && !sync.last && !sync.error)
  async function start() {
    setProblem('')
    setStarting(true)
    try { await api.sync(); refresh() }
    catch (err) { setProblem(errorText(err)) }
    finally { setStarting(false) }
  }
  return <>
    <header className="masthead">
      <a className="wordmark" href="#inbox" aria-label="Relay delivery recovery desk">
        <img src={new URL('./relay.svg', import.meta.url).href} alt="" width="35" height="35"/>
        <span><b>Relay</b><span>Delivery recovery desk</span></span>
      </a>
      <nav aria-label="Main navigation">
        {navigation.map(([id, Icon, label]) =>
          <a key={id} href={'#'+id} aria-current={page === id ? 'page' : undefined}><Icon/>{label}</a>)}
      </nav>
      <div className="sync">
        <div className="sync-meta">
          <div className="row">
            <i className={`dot ${connecting ? 'muted' : sync.error || !sync.connected ? 'danger' : 'success'}`}/>
            {connecting ? 'Connecting…' : sync.error ? 'Sync interrupted' : sync.connected ? 'Live sandbox' : 'TMS offline'}
          </div>
          <span className="muted mini" title={sync?.last ? dateTime(sync.last) : undefined}>
            {syncing ? `Syncing page ${sync?.page || 1}` : sync?.last ? 'Synced ' + time(sync.last) + ' IST' : 'No sync yet'}
          </span>
        </div>
        <button className="button" disabled={syncing}
          onClick={start}><RefreshCw className={syncing ? 'spinner' : ''}/>{syncing ? 'Syncing' : 'Sync TMS'}</button>
      </div>
    </header>
    {(problem || sync?.error) && <Notice retry={!syncing ? start : undefined}>{problem || sync?.error}</Notice>}
  </>
}

function Desk() {
  const [page, setPage] = useState(currentPage)
  const [filters, setFilters] = useState<Filters>({})
  const [selected, setSelected] = useState('')
  const [pane, setPane] = useState<'list' | 'thread' | 'shipment'>('list')
  const feed = useFeed(JSON.stringify(filters), () => api.dashboard(filters), 3500)
  const last = useRef<Dashboard | undefined>(undefined)
  const data = feed.data ?? last.current
  const active = selected || feed.data?.rows[0]?.id || ''
  const detail = useFeed(page === 'inbox' ? active : '', () => api.detail(active), 2000)
  useEffect(() => {
    if (feed.data) {
      last.current = feed.data
      // New shipments can arrive while someone is typing. Keep the active thread pinned.
      if (!selected && feed.data.rows.length) setSelected(feed.data.rows[0].id)
    }
  }, [feed.data, selected])
  useEffect(() => {
    const navigate = () => {
      setPage(currentPage())
      if (currentPage() !== 'inbox') setPane('list')
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  function filter(next: Filters) {
    setSelected('')
    setPane('list')
    setFilters(next)
  }
  function select(id: string) {
    setSelected(id)
    setPane('thread')
    if (page !== 'inbox') location.hash = '#inbox'
  }

  const listProps = data && {
    data, filters, filter, select, loading: !feed.data, active,
  }
  return <div className={`desk page-${page} pane-${pane}`}>
    <Header page={page} sync={data?.sync} refresh={feed.refresh} />
    {feed.error && <Notice retry={feed.refresh}>{feed.error}</Notice>}
    {!data || !listProps ? !feed.error && <Loading>Opening the delivery desk…</Loading> :
      <main>
        {page === 'inbox' && <>
          <MetricsRow metrics={data.metrics}/>
          <InboxPage {...listProps} pane={pane} show={setPane} detail={detail.data} detailError={detail.error}
            refresh={() => { detail.refresh(); feed.refresh() }}/>
        </>}
        {page === 'shipments' && <ShipmentsPage {...listProps} created={id => {
          filter({})
          select(id)
          feed.refresh()
        }}/>}
        {page === 'analytics' && <Analytics metrics={data.metrics}/>}
        {page === 'settings' && <Settings brands={data.brands}/>}
      </main>}
    {data && <span className="visually-hidden" aria-live="polite">{formatNumber(data.metrics.total)} shipments synced</span>}
  </div>
}

const token = /^\/chat\/([a-zA-Z0-9_-]+)\/?$/.exec(location.pathname)?.[1]
createRoot(document.getElementById('root')!).render(token ? <CustomerChat token={token}/> : <Desk/>)
