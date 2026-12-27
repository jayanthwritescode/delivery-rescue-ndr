import { useState, type ReactNode } from 'react'
import { CircleAlert, ClipboardList, History, Package, X } from 'lucide-react'
import { api, type Detail } from '../web-api.js'
import { actions, CopyButton, dateTime, phases, reasons, rupees, When } from './shared.js'

function Field({label, children}: {label: string; children: ReactNode}) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>
}

function Proposal({detail}: {detail: Detail}) {
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const {state, operations, phase} = detail
  const latest = operations.at(-1)
  async function verify(){
    setBusy(true)
    setNotice('')
    try { await api.verify(detail.id) }
    catch(e) { setNotice(e instanceof Error?e.message:'Verification unavailable') }
    finally { setBusy(false) }
  }
  const address = state.pending?.type === 'address_update' ? state.pending.payload : state.address
  const schedule = state.pending?.type === 'reattempt' ? state.pending.payload : state
  const status = latest?.status.replace(/_/g, ' ').toLowerCase()
  const tone = !latest ? 'muted' : status === 'succeeded' ? 'success' : status === 'failed' ? 'danger' : 'warning'
  return <section>
    <h3 className="row"><ClipboardList/>Recovery action</h3>
    <dl>
      <Field label="Status">{phases[phase]}</Field>
      {state.pending && <Field label="Proposal">{actions[state.pending.type]}</Field>}
      {schedule.date && <Field label="Date">{schedule.date}</Field>}
      {schedule.slot && <Field label="Slot">{schedule.slot}</Field>}
      {address?.line1 && <Field label="Address">{address.line1}</Field>}
      {address?.landmark && <Field label="Landmark">{address.landmark}</Field>}
      {address?.city && <Field label="City">{address.city}</Field>}
      {address?.pincode && <Field label="Pincode">{address.pincode}</Field>}
      {address && <Field label="Serviceability">{state.serviceable === undefined ? 'Unverified' :
        state.serviceable ? <span className="success">Serviceable</span> : <span className="danger">Unavailable</span>}</Field>}
      <Field label="TMS write-back">
        <span className={`op-status ${tone}`}>{status || 'No write yet'}</span>
      </Field>
      {latest && <>
        <Field label="Last action">{actions[latest.type]}</Field>
        <Field label="Attempts">{latest.attempts}</Field>
      </>}
    </dl>
    {operations.some(o=>o.status==='uncertain') && <>
      <button className="button" onClick={verify} disabled={busy}>{busy?'Checking…':'Verify with TMS'}</button>
      <p role="status" className="small muted">{notice||'Checks the courier record without repeating the action.'}</p>
    </>}
  </section>
}

export function ShipmentDetails({detail: d, close}: {detail: Detail; close: () => void}) {
  return <>
    <div className="detail-head spread">
      <div className="row"><Package/><h2>Shipment details</h2></div>
      <button className="icon-btn flat close-detail" aria-label="Close details" onClick={close}><X/></button>
    </div>
    <section className="shipment-info">
      <div className="reference row">
        <span className="muted small">AWB</span>
        <strong>{d.awb}</strong>
        <CopyButton value={d.awb}/>
      </div>
      <div className="issue">
        <CircleAlert/>
        <div><strong>{reasons[d.reason]}</strong><p>{d.remark}</p></div>
      </div>
      <dl>
        <Field label="Brand">{d.brand}</Field>
        <Field label="Customer">{d.phone}</Field>
        <Field label="Destination">{d.city}</Field>
        <Field label="Attempt" ><span title={dateTime(d.attemptedAt)}>#{d.attempt} · <When at={d.attemptedAt} compact/></span></Field>
        <Field label="Payment">{d.paymentMode}</Field>
        <Field label="Order amount">{rupees(d.amount)}</Field>
      </dl>
    </section>
    <Proposal detail={d}/>
    <section>
      <h3 className="row"><History/>Activity timeline</h3>
      <ol className="timeline">
        {d.timeline.map((item, i) => <li key={i}>
          <span>{item.text}</span>
          <When at={item.at} compact/>
        </li>)}
      </ol>
    </section>
  </>
}
