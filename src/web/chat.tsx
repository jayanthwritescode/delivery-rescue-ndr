import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowUpRight, Bot, CircleCheck, ClipboardCheck, Hand, Headphones, Languages, MessageCircle,
  Package, PanelRight, Send, ShieldCheck, UserRound,
} from 'lucide-react'
import { api, type Chat, type Detail, type Message } from '../web-api.js'
import { deliveryDates, shift, todayIST } from '../domain/schedule.js'
import {
  actions, Avatar, day, errorText, languages, Loading, Notice, phases, reasons, sameDay, useFeed, When,
} from './shared.js'

function Messages({messages, detail}: {messages: Message[]; detail?: Detail}) {
  const list = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  useEffect(() => {
    if (list.current && atBottom.current) list.current.scrollTop = list.current.scrollHeight
  }, [messages.length])
  const isDesk = !!detail
  const first = messages[0]?.at
  const events = detail?.timeline.filter(item => /take.?over|operator|automation|reminder|escalat|write.back|opt.out|returned to|confirmed/i.test(item.text)) || []

  return <div className="messages scroll" ref={list} role="log" aria-label="Messages" onScroll={e => {
    const el = e.currentTarget
    atBottom.current = el.scrollHeight - el.clientHeight - el.scrollTop < 75
  }}>
    {first && <div className="date-divider">{day(first)}</div>}
    {detail && <div className="event"><Package/>NDR received · {reasons[detail.reason]}</div>}
    {messages.map(({role, at, text}, i) => {
      const incoming = isDesk ? role === 'customer' : role !== 'customer'
      const name = role === 'customer' ? detail?.name : role === 'operator' ? (isDesk ? 'Operator' : 'Delivery support') : 'Relay agent'
      const subsequent = messages[i + 1]?.at
      return <div key={at + i}>
        {i > 0 && !sameDay(at, messages[i - 1].at) && <div className="date-divider">{day(at)}</div>}
        <div className={`message ${role} ${incoming ? 'incoming' : 'outgoing'}`}>
          {isDesk && <div className="sender row small">
            {role === 'customer' ? <UserRound/> : role === 'operator' ? <Headphones/> : <Bot/>}
            {name}
          </div>}
          <div className="bubble" dir="auto">
            <p>{text}</p>
            <When at={at}/>
          </div>
        </div>
        {events.filter(event => event.at >= at && (!subsequent || event.at < subsequent))
          .map((item, n) => <div key={n} className="event"><CircleCheck/>{item.text}</div>)}
      </div>
    })}
  </div>
}

function Composer({placeholder, disabled = false, send, suggestions = []}: {
  placeholder: string; disabled?: boolean; send: (text: string) => Promise<unknown>; suggestions?: string[]
}) {
  const [value, setValue] = useState('')
  const [sending, setSending] = useState('')
  const [problem, setProblem] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  async function submit(text: string) {
    const clean = text.trim()
    if (disabled || sending || !clean) return
    setSending(clean)
    setProblem('')
    try {
      await send(clean)
      setValue('')
      if (window.matchMedia('(pointer: fine)').matches) setTimeout(() => input.current?.focus(), 0)
    } catch (err) {
      setProblem(errorText(err))
      setValue(clean)
    } finally { setSending('') }
  }

  return <div className="composer">
    {problem && <Notice>{problem}</Notice>}
    {sending && <div className="sending row muted" role="status"><i className="dot"/>Sending and checking for a reply…</div>}
    {suggestions.length > 0 && !value && !sending && !disabled && <div className="suggestions">
      {suggestions.map(text => <button key={text} onClick={() => submit(text)}>{text}</button>)}
    </div>}
    <form className={'compose ' + (disabled ? 'disabled' : '')} onSubmit={e => {e.preventDefault(); void submit(value)}}>
      <textarea rows={1} ref={input} value={sending || value} disabled={disabled || !!sending}
        aria-label={placeholder} placeholder={placeholder} maxLength={1200}
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit(value)
          }
        }}/>
      <button className="button green" aria-label="Send message" title="Send message"
        disabled={!value.trim() || disabled || !!sending}><Send/></button>
    </form>
  </div>
}

export function Thread({detail, refresh, back, inspect}: {
  detail: Detail; refresh: () => void; back: () => void; inspect: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const human = detail.owner === 'human'
  const blocked = detail.phase === 'OPTED_OUT'
  const waiting = detail.phase === 'WRITE_PENDING'
  const pending = detail.state.pending
  async function toggleOwner() {
    setBusy(true)
    setProblem('')
    try {
      await api.owner(detail.id, human ? 'agent' : 'human')
      refresh()
    } catch (err) { setProblem(errorText(err)) }
    finally { setBusy(false) }
  }
  return <>
    <div className="thread-head spread">
      <div className="row">
        <button className="icon-btn flat mobile-back" onClick={back} aria-label="Back to inbox"><ArrowLeft/></button>
        <Avatar name={detail.name} seed={detail.awb} large/>
        <div className="shrink">
          <h2 className="truncate">{detail.name}</h2>
          <div className="row muted small thread-sub">
            <span className="truncate">{detail.brand}</span><i>·</i><Languages/>{languages[detail.language]}
          </div>
        </div>
      </div>
      <div className="row">
        {!blocked && <button className={'button ' + (human ? '' : 'green')} onClick={toggleOwner} disabled={busy || waiting}>
          {human ? <><Bot/>Return to agent</> : <><Hand/>Take over</>}
        </button>}
        <button className="icon-btn inspect" onClick={inspect} title="Shipment details" aria-label="Show shipment details"><PanelRight/></button>
      </div>
    </div>
    {problem && <Notice>{problem}</Notice>}
    <Messages messages={detail.messages} detail={detail}/>
    {pending && !blocked && <div className="pending row small"><ClipboardCheck/>
      <span><strong>{actions[pending.type]}</strong> · {phases[detail.phase]}</span>
    </div>}
    <div className="thread-foot">
      <div className="spread small">
        <span className={`row ${human ? 'info' : 'muted'}`}>
          {human ? <Headphones/> : <Bot/>}
          {blocked ? 'Messaging stopped' : human ? 'Operator in control' : detail.phase === 'ESCALATED' ? 'Needs an operator' :
            ['RESOLVED','RTO_CONFIRMED','CLOSED'].includes(detail.phase) ? phases[detail.phase] : 'Relay agent active'}
        </span>
        <a className="link row" href={'/chat/' + encodeURIComponent(detail.token)} target="_blank" rel="noreferrer">
          Open customer chat <ArrowUpRight/>
        </a>
      </div>
      <Composer placeholder={blocked ? 'Customer opted out' : human ? 'Reply as an operator…' : 'Take over to send a reply'}
        disabled={blocked || !human || busy}
        send={async text => { await api.reply(detail.id, text); refresh() }}/>
    </div>
  </>
}

const copy = {
  en: {
    yes: 'Yes, correct', no: 'No', pay: 'Pay online', later: 'Tomorrow', after: 'Day after tomorrow',
    slots: ['morning','evening'], address: 'Change my address', placeholder: 'Type a message',
    privacy: 'Never share an OTP, card details or UPI PIN.', stopped: 'You opted out of delivery messages.',
  },
  hinglish: {
    yes: 'Haan sahi hai', no: 'Nahi', pay: 'UPI se pay karna hai', later: 'Kal', after: 'Parso',
    slots: ['subah','shaam'], address: 'Address badalna hai', placeholder: 'Message likhein',
    privacy: 'OTP, card details ya UPI PIN kabhi share na karein.', stopped: 'Delivery messages band hain.',
  },
  hi: {
    yes: 'हाँ, सही है', no: 'नहीं', pay: 'ऑनलाइन भुगतान', later: 'कल', after: 'परसों',
    slots: ['सुबह','शाम'], address: 'पता बदलना है', placeholder: 'मैसेज लिखें',
    privacy: 'ओटीपी, कार्ड की जानकारी या यूपीआई पिन कभी साझा न करें।', stopped: 'डिलीवरी के मैसेज बंद हैं।',
  },
  ta: {
    yes: 'ஆம், சரி', no: 'இல்லை', pay: 'ஆன்லைனில் பணம் செலுத்த', later: 'நாளை', after: 'நாளை மறுநாள்',
    slots: ['காலை','மாலை'], address: 'முகவரியை மாற்ற வேண்டும்', placeholder: 'செய்தி எழுதுங்கள்',
    privacy: 'OTP, கார்டு விவரங்கள் அல்லது UPI PIN பகிர வேண்டாம்.', stopped: 'டெலிவரி செய்திகள் நிறுத்தப்பட்டுள்ளன.',
  },
}

function suggestions(chat: Chat) {
  const t = copy[chat.language]
  if (chat.owner === 'human') return []
  if (chat.phase === 'AWAITING_CONFIRMATION') return [t.yes, t.no]
  if (!['AWAITING_CUSTOMER','COLLECTING_SCHEDULE','COLLECTING_PAYMENT_CHOICE'].includes(chat.phase)) return []
  const now = new Date()
  const date = deliveryDates(now).includes(shift(todayIST(now), 1)) ? t.later : t.after
  const slots = t.slots.map(slot => date + ' ' + slot)
  if (chat.phase === 'COLLECTING_SCHEDULE') return slots
  if (chat.reason === 'ADDRESS_ISSUE') return [t.address,...slots]
  return chat.phase === 'COLLECTING_PAYMENT_CHOICE' || chat.reason === 'COD_NOT_READY' ? [t.pay,...slots] : [...slots,t.pay]
}

export function CustomerChat({token}: {token: string}) {
  const {data: chat, error, refresh} = useFeed(token, () => api.chat(token), 1800)
  useEffect(() => { document.title = 'Delivery support · Relay' }, [])
  const t = copy[chat?.language || 'en']
  const optedOut = chat?.phase === 'OPTED_OUT'
  return <main className="customer-page">
    <section className="customer-chat">
      {error && <Notice retry={refresh}>{error}</Notice>}
      {!chat ? !error && <Loading>Opening chat…</Loading> : <>
        <header className="spread">
          <div className="row">
            <span className="chat-logo"><Package/></span>
            <div className="shrink">
              <h2 className="truncate">{chat.brand} · Delivery support</h2>
              <div className="small">{chat.awb}</div>
            </div>
          </div>
          <span className="customer-live row mini"><MessageCircle/>{error ? 'Reconnecting' :
            chat.owner === 'human' ? 'Operator' : 'Relay chat'}</span>
        </header>
        <Messages messages={chat.messages}/>
        <footer>
          {optedOut ? <p className="opted">{t.stopped}</p> : <>
            <Composer placeholder={t.placeholder} suggestions={suggestions(chat)}
              send={async text => {await api.send(token, text); refresh()}}/>
            <span className="muted row mini"><ShieldCheck/>{t.privacy}</span>
          </>}
        </footer>
      </>}
    </section>
  </main>
}
