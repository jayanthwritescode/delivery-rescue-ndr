import { CircleCheck, CircleHelp, Clock3, Headset, MessagesSquare, PackageCheck, type LucideIcon } from 'lucide-react'
import type { Metrics } from '../web-api.js'
import { actions, formatNumber, languages, reasons, rupees } from './shared.js'

function duration(minutes: number | null) {
  if (minutes === null) return '—'
  if (minutes < 1) return '<1m'
  const n = Math.round(minutes)
  return n < 60 ? n + 'm' : Math.floor(n / 60) + 'h ' + (n % 60) + 'm'
}
function rate(n: number, d: number) {
  if (!d) return '—'
  const pct = 100 * n / d
  if (pct > 0 && pct < .1) return '<0.1%'
  return formatNumber(Math.round(pct * 10) / 10) + '%'
}

function Stat({icon: Icon, tone, name, value, help}: {
  icon: LucideIcon; tone: string; name: string; value: string; help: string
}) {
  return <div className="stat" tabIndex={0} aria-label={name + ' ' + value + '. ' + help}>
    <span className={'tint stat-icon ' + tone}><Icon/></span>
    <div>
      <span className="stat-label">{name}<CircleHelp/></span>
      <strong>{value}</strong>
    </div>
    <span role="tooltip">{help}</span>
  </div>
}

export function MetricsRow({metrics: m}: {metrics: Metrics}) {
  return <section className="panel metrics" aria-label="All shipments">
    <Stat icon={MessagesSquare} name="Contacted" tone="info" value={formatNumber(m.contacted)}
      help={'Opening posted in web chat for ' + formatNumber(m.contacted) + ' of ' + formatNumber(m.total) + ' shipments. Read receipts are unavailable.'}/>
    <Stat icon={CircleCheck} name="Resolved" tone="success" value={formatNumber(m.resolved)}
      help="Shipments with a completed operational outcome. Delivery is tracked separately by the courier."/>
    <Stat icon={PackageCheck} name="Rescue rate" tone="success" value={rate(m.rescued, m.contacted)}
      help={formatNumber(m.rescued) + ' contacted shipments with a successful reattempt booking, address update or prepaid switch. A proxy for recovery.'}/>
    <Stat icon={Clock3} name="Median resolution" tone="muted" value={duration(m.medianMinutes)}
      help="Median time from first web outreach to operational resolution among resolved shipments."/>
    <Stat icon={Headset} name="Needs attention" tone="warning" value={formatNumber(m.attention)}
      help="Shipments needing desk review, including escalations and failed write-backs."/>
  </section>
}

function Bars({title, values, labels}: {title: string; values: Record<string,number>; labels: Record<string,string>}) {
  const items = Object.entries(values).filter(([,n]) => n > 0).sort((a,b) => b[1]-a[1])
  const max = Math.max(...Object.values(values), 1)
  return <article className="panel bars">
    <h2>{title}</h2>
    {items.length ? items.map(([key, n]) => <div className="bar" key={key}>
      <div className="spread"><span>{labels[key] || key}</span><strong>{formatNumber(n)}</strong></div>
      <div className="rail"><i style={{width: (100*n/max)+'%'}}/></div>
    </div>) : <p className="muted">No recorded activity yet.</p>}
  </article>
}

export function Analytics({metrics: m}: {metrics: Metrics}) {
  const {outbound, inference, human, infrastructure} = m.rates
  const volume = [
    ['Contact rate', m.contacted, m.total, 'total'],
    ['Customer response', m.replied, m.contacted, 'contacted'],
    ['Resolution rate', m.resolved, m.contacted, 'contacted'],
    ['Escalation rate', m.escalated, m.total, 'total'],
  ] as const
  return <div className="analytics scroll">
    <div className="page-heading spread wrap">
      <h1>Analytics</h1>
      <span className="muted small">All brands · {formatNumber(m.total)} shipments · All time</span>
    </div>
    <MetricsRow metrics={m}/>
    <div className="analysis-grid">
      <article className="panel">
        <h2>Customer engagement</h2>
        <div className="ratios">
          {volume.map(([label, n, d, base]) => <div key={label}>
            <div className="spread"><span>{label}</span><strong>{rate(n, d)}</strong></div>
            <span className="muted small">{formatNumber(n)} of {formatNumber(d)} {base} shipments</span>
          </div>)}
        </div>
      </article>
      <Bars title="Delivery issues" values={m.byReason} labels={reasons}/>
      <Bars title="Conversation language" values={m.byLanguage} labels={languages}/>
      <Bars title="Recovery actions" values={m.byAction} labels={actions}/>
      <article className="panel outcomes">
        <h2>Operational outcomes</h2>
        <dl>
          <div><dt>Rescued shipments (proxy)</dt><dd className="success">{formatNumber(m.rescued)}</dd></div>
          <div><dt>Returns confirmed</dt><dd>{formatNumber(m.rto)}</dd></div>
          <div><dt>Pending TMS writes</dt><dd>{formatNumber(m.pending)}</dd></div>
          <div><dt>Failed writes</dt><dd className={m.failed ? 'danger' : ''}>{formatNumber(m.failed)}</dd></div>
        </dl>
        <p className="small muted">A confirmed recovery action counts once per shipment. Final delivery outcomes are unavailable in this feed.</p>
      </article>
      <article className="panel economics">
        <h2>Cost per rescue</h2>
        <div className="row">
          <strong>{m.costPerRescue === null ? '—' : rupees(m.costPerRescue)}</strong>
          <span className={m.costPerRescue !== null && m.costPerRescue > 10 ? 'warning' : 'muted'}>
            {m.costPerRescue === null ? '₹10 threshold' : m.costPerRescue > 10 ? 'Above ₹10 threshold' : 'Within ₹10 threshold'}
          </span>
        </div>
        <p className="small">Estimated spend of {rupees(m.estimatedCost)} across the desk, with {formatNumber(m.rescued)} {m.rescued === 1 ? 'shipment' : 'shipments'} rescued by proxy.</p>
        <p className="small muted">Estimates use {rupees(outbound)} per outbound message, {rupees(inference)} per local inference, {rupees(infrastructure)} for hosting per shipment and {rupees(human)} per escalation.</p>
        {m.rescued > 0 && <p className="small tint success note">Potential freight avoided if every rescue prevents a return · {rupees(150 * m.rescued)}–{rupees(200 * m.rescued)}</p>}
      </article>
    </div>
  </div>
}
