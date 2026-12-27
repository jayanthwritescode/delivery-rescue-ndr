import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Inbox, ListFilter, PackageOpen, Plus, Search, X } from 'lucide-react'
import type { Language, Reason } from '../domain/types.js'
import { api, type Dashboard, type Detail, type Filters, type Row } from '../web-api.js'
import { Avatar, errorText, formatNumber, languages, Loading, Notice, phases, reasons, Status, When } from './shared.js'
import { Thread } from './chat.js'
import { ShipmentDetails } from './shipment.js'

interface ListProps {
  data: Dashboard
  filters: Filters
  filter: (next: Filters) => void
  select: (id: string) => void
  active: string
  loading: boolean
}
type Pane = 'list' | 'thread' | 'shipment'

function FilterMenu({filters, filter, data}: ListProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const count = ['reason','brand','language','phase','owner','attention'].filter(k => filters[k as keyof Filters]).length
  const group = (key: keyof Filters, label: string, options: Record<string, string>) =>
    <label>{label}
      <select name={key} aria-label={label} defaultValue={filters[key] || ''}>
        <option value="">All</option>
        {Object.entries(options).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  return <>
    <button className={'icon-btn filter-toggle' + (count ? ' applied' : '')} title="Filters" aria-label="Filters"
      onClick={() => dialog.current?.showModal()}>
      <ListFilter/>{count > 0 && <b>{count}</b>}
    </button>
    <dialog ref={dialog} aria-label="Filter shipments" onClick={event => { if (event.target === dialog.current) dialog.current?.close() }}>
      <form key={JSON.stringify(filters)} method="dialog" onSubmit={event => {
        event.preventDefault()
        const next = Object.fromEntries([...new FormData(event.currentTarget)].filter(([,v])=>v))
        dialog.current?.close()
        filter({...(filters.q ? {q:filters.q} : {}), ...next})
      }}>
        <div className="spread">
          <h2>Filter shipments</h2>
          <button className="icon-btn flat" type="button" aria-label="Close" onClick={() => dialog.current?.close()}><X/></button>
        </div>
        {group('brand','Brand',Object.fromEntries(data.brands.map(b => [b,b])))}
        {group('reason','Delivery issue',reasons)}
        {group('language','Language',languages)}
        {group('phase','Status',phases)}
        {group('owner','Owner',{agent:'Relay agent', human:'Operator'})}
        <label className="row"><input type="checkbox" name="attention" value="true" defaultChecked={!!filters.attention}/>Needs attention only</label>
        <div className="spread">
          <button className="link" type="button" onClick={() => {
            filter(filters.q ? {q:filters.q} : {}); dialog.current?.close()
          }}>Clear filters</button>
          <button className="button green">Apply filters</button>
        </div>
      </form>
    </dialog>
  </>
}

function SearchTools(props: ListProps) {
  const {filters, filter} = props
  const [value, setValue] = useState(filters.q || '')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    function focus(event: KeyboardEvent) {
      if (event.key === '/' && !(event.target instanceof HTMLElement &&
        event.target.closest('input,textarea,select,dialog,[contenteditable]'))) {
        event.preventDefault()
        ref.current?.focus()
      }
    }
    window.addEventListener('keydown', focus)
    return () => window.removeEventListener('keydown', focus)
  }, [])
  useEffect(() => setValue(filters.q || ''), [filters.q])
  useEffect(() => {
    if (value.trim() === (filters.q || '')) return
    const timer = setTimeout(() => filter({...filters, q: value.trim(), offset: '0'}), 260)
    return () => clearTimeout(timer)
  }, [value, filters, filter])
  return <div className="row search-tools">
    <div className="search row">
      <Search/>
      <input aria-label="Search by AWB, brand or customer" ref={ref} placeholder="AWB, brand or customer"
        maxLength={80} value={value} onChange={e => setValue(e.target.value)}
        onKeyDown={e => {if (e.key === 'Escape') setValue('')}}/>
      {value ? <button className="small" aria-label="Clear search" onClick={() => setValue('')}><X/></button> : <kbd>/</kbd>}
    </div>
    <FilterMenu {...props}/>
  </div>
}

function QueueTabs({filters, filter, data}: ListProps) {
  const selected = filters.attention ? 'attention' : filters.owner === 'human' ? 'human' : 'all'
  function choose(tab: string) {
    filter({...filters, attention: tab === 'attention' ? 'true' : '', owner:tab === 'human' ? 'human' : '', offset:'0'})
  }
  return <div className="queues" aria-label="Queue">
    <button aria-pressed={selected === 'all'} onClick={() => choose('all')}>All</button>
    <button aria-pressed={selected === 'attention'} onClick={() => choose('attention')}>
      Needs attention {data.metrics.attention > 0 && <span>{formatNumber(data.metrics.attention)}</span>}
    </button>
    <button aria-pressed={selected === 'human'} onClick={() => choose('human')}>Taken over</button>
  </div>
}

function Paging({filters, filter, data, loading}: ListProps) {
  if (!data.count && !Number(filters.offset)) return null
  const start = Number(filters.offset || 0)
  const limit = Number(filters.limit || 50)
  const show = (n: number) => filter({...filters, offset: String(Math.max(0, n))})
  return <div className="paging spread muted small">
    <span>{data.rows.length ? `${formatNumber(start+1)}–${formatNumber(start+data.rows.length)}` : '0'} of {formatNumber(data.count)}</span>
    <div className="row">
      <button className="icon-btn" aria-label="Previous page" disabled={!start || loading} onClick={() => show(start-limit)}><ChevronLeft/></button>
      <button className="icon-btn" aria-label="Next page" disabled={start + limit >= data.count || loading} onClick={() => show(start+limit)}><ChevronRight/></button>
    </div>
  </div>
}

function Empty({data, filter}: ListProps) {
  return <div className="state">
    <Inbox/>
    {data.metrics.total ? <>
      <h3>No matching shipments</h3>
      <button className="link" onClick={() => filter({})}>Show all shipments</button>
    </> : data.sync.running ? <h3>Fetching your first shipments…</h3> : <>
      <h3>Inbox is clear</h3>
      <p>{data.sync.connected ? 'Use Sync TMS to check for new delivery issues.' : 'Connect a sandbox API key to start syncing.'}</p>
    </>}
  </div>
}

function QueueRow({item, select, active}: {item: Row; select: ListProps['select']; active: boolean}) {
  return <button className="queue-row" aria-current={active ? 'true' : undefined}
    onClick={() => select(item.id)}>
    <Avatar name={item.name} seed={item.awb}/>
    <span className="queue-copy">
      <span className="spread">
        <strong className="truncate">{item.name}</strong>
        <When at={item.updated} compact/>
      </span>
      <span className="queue-reference truncate">{item.brand}<span> · </span>{item.awb}</span>
      <span className="preview truncate">{item.preview || reasons[item.reason]}</span>
      <span className="spread">
        <Status phase={item.phase} human={item.owner === 'human'}/>
        {item.attention && (item.phase !== 'ESCALATED' || item.owner === 'human') && <span className="warning mini">Needs attention</span>}
      </span>
    </span>
  </button>
}

export function InboxPage(props: ListProps & {
  pane: Pane; show: (pane: Pane) => void; detail?: Detail; detailError?: string; refresh: () => void
}) {
  const {data, filters, active, select, loading, detail, detailError, show, refresh} = props
  return <div className="panel workspace">
    <section className="queue" aria-label="Conversation list">
      <div className="queue-head">
        <div className="row"><h2>Conversations</h2><span className="count">{formatNumber(data.count)}</span></div>
        <SearchTools {...props}/>
        <QueueTabs {...props}/>
      </div>
      <div className="queue-list scroll" key={JSON.stringify(filters)} aria-busy={loading}>
        {loading ? <Loading/> : data.rows.length ? data.rows.map(item =>
          <QueueRow key={item.id} item={item} select={select} active={item.id === active}/>) : <Empty {...props}/>}
      </div>
      <Paging {...props}/>
    </section>
    <section className="thread" aria-label="Conversation">
      {!detail && <button className="button mobile-back" onClick={() => show('list')}><ChevronLeft/>Back to inbox</button>}
      {detailError && <Notice retry={refresh}>{detailError}</Notice>}
      {detail ? <Thread key={detail.id} detail={detail} refresh={refresh} back={() => show('list')} inspect={() => show('shipment')}/> :
        active ? !detailError && <Loading/> :
        <div className="state"><PackageOpen/><h3>Select a conversation</h3><p>Shipment details and messages will appear here.</p></div>}
    </section>
    <aside className="details scroll" aria-label="Shipment details" key={active}>
      {detail ? <ShipmentDetails detail={detail} close={() => show('thread')}/> :
        <div className="state"><PackageOpen/><h3>Shipment details</h3></div>}
    </aside>
  </div>
}

function TestShipment({created}: {created: (id: string) => void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [language, setLanguage] = useState<Language>('en')
  const [reason, setReason] = useState<Reason>('CUSTOMER_NOT_REACHABLE')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  async function create() {
    if (busy) return
    setBusy(true)
    setProblem('')
    try {
      const shipment = await api.create(reason, language)
      dialog.current?.close()
      created(shipment.id)
    } catch (err) { setProblem(errorText(err)) }
    finally { setBusy(false) }
  }
  return <>
    <button className="button green" onClick={() => { setProblem(''); dialog.current?.showModal() }}>
      <Plus/>Test shipment
    </button>
    <dialog ref={dialog} aria-label="Test shipment" onCancel={e => { if (busy) e.preventDefault() }}>
      <form onSubmit={e => {e.preventDefault(); void create()}}>
        <div className="spread">
          <h2>Test shipment</h2>
          <button className="icon-btn flat" type="button" aria-label="Close" disabled={busy} onClick={() => dialog.current?.close()}><X/></button>
        </div>
        <p className="muted">Create a fresh delivery issue in the live Dellivery sandbox and open its conversation.</p>
        <label>Delivery issue
          <select aria-label="Delivery issue" value={reason} disabled={busy} onChange={e => setReason(e.target.value as Reason)}>
            {Object.entries(reasons).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select>
        </label>
        <label>Language
          <select aria-label="Language" value={language} disabled={busy} onChange={e => setLanguage(e.target.value as Language)}>
            {Object.entries(languages).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select>
        </label>
        {problem && <Notice>{problem}</Notice>}
        <button className="button green" disabled={busy}>{busy ? 'Creating…' : 'Create shipment'}</button>
      </form>
    </dialog>
  </>
}

export function ShipmentsPage(props: ListProps & {created: (id: string) => void}) {
  const {data, filters, loading, select} = props
  return <section className="panel register">
    <div className="spread wrap">
      <div className="row"><h1>Shipments</h1><span className="count">{formatNumber(data.count)}</span></div>
      <div className="row wrap register-tools">
        <SearchTools {...props}/>
        <TestShipment created={props.created}/>
      </div>
    </div>
    <div className="scroll" key={JSON.stringify(filters)}>
      <table>
        <thead><tr><th>Shipment</th><th>Brand</th><th>Customer</th><th>Delivery issue</th><th>Language</th><th>Status</th><th>Updated</th><th/></tr></thead>
        <tbody>
          {!loading && data.rows.map(row => <tr key={row.id} onClick={() => select(row.id)}>
            <td><button className="link">{row.awb}</button></td><td>{row.brand}</td><td>{row.name}</td>
            <td>{reasons[row.reason]}</td><td>{languages[row.language]}</td>
            <td><Status phase={row.phase} human={row.owner === 'human'}/></td>
            <td><When at={row.updated} compact/></td><td><ChevronRight/></td>
          </tr>)}
        </tbody>
      </table>
      {loading ? <Loading/> : !data.rows.length && <Empty {...props}/>}
    </div>
    <Paging {...props}/>
  </section>
}
