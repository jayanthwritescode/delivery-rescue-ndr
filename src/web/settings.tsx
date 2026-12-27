import { useState } from 'react'
import { Check, ShieldCheck } from 'lucide-react'
import { defaults, type BrandConfig } from '../domain/types.js'
import { api } from '../web-api.js'
import { actions, errorText, languages, Loading, Notice, useFeed } from './shared.js'

function toggle<T>(items: T[], target: T) {
  return items.includes(target) ? items.filter(x => x !== target) : [...items, target]
}

function ConfigForm({brand, initial}: {brand: string; initial: BrandConfig}) {
  const [config, setConfig] = useState(initial)
  const [saved, setSaved] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const dirty = JSON.stringify(config) !== JSON.stringify(saved)
  function change(update: Partial<BrandConfig>) {
    setNotice('')
    setError('')
    setConfig({...config, ...update})
  }
  async function save() {
    setError('')
    setBusy(true)
    try {
      const result = await api.save(brand, config)
      setConfig(result)
      setSaved(result)
      setNotice('Saved for ' + brand)
    } catch (err) { setError(errorText(err)) }
    finally { setBusy(false) }
  }
  function minutes(key: 'reminderMinutes'|'escalationMinutes', label: string) {
    return <label className="delay">{label}
      <span className="row"><input type="number" value={config[key] || ''} required min="1" max="1440" step="1"
        onChange={e => change({[key]: Number(e.target.value)})}/>minutes</span>
    </label>
  }
  return <form className="panel config" onSubmit={e => { e.preventDefault(); void save() }}>
    <fieldset disabled={busy}>
      <section>
        <div>
          <h3>Conversation style</h3>
          <p>Use the customer’s preferred language when enabled.</p>
        </div>
        <div>
          <div className="row tone">
            {(['friendly','formal'] as const).map(t =>
              <button key={t} type="button" aria-pressed={config.tone === t} onClick={() => change({tone: t})}>{t}</button>)}
          </div>
          <div className="choices">
            {defaults.languages.map(lang => <label key={lang}>
              <input type="checkbox" checked={config.languages.includes(lang)}
                onChange={() => change({languages: toggle(config.languages, lang)})}/>{languages[lang]}
            </label>)}
          </div>
          {!config.languages.length && <p className="danger">Choose at least one language.</p>}
        </div>
      </section>
      <section>
        <div>
          <h3>Allowed actions</h3>
          <p>Customers must confirm each proposed change.</p>
        </div>
        <div className="choices">
          {defaults.actions.map(action => <label key={action}>
            <input type="checkbox" checked={config.actions.includes(action)}
              onChange={() => change({actions: toggle(config.actions, action)})}/>{actions[action]}
          </label>)}
        </div>
      </section>
      <section>
        <div>
          <h3>Unanswered chats</h3>
          <p>After one reminder, escalate to the delivery desk.</p>
        </div>
        <div className="delays">
          {minutes('reminderMinutes', 'Reminder after first message')}
          {minutes('escalationMinutes', 'Escalation after reminder')}
        </div>
      </section>
    </fieldset>
    {error && <Notice>{error}</Notice>}
    <footer className="spread wrap">
      <span className="row small success" role="status">{notice && <><Check/>{notice}</>}</span>
      <div className="row">
        {dirty && <button type="button" className="button" disabled={busy} onClick={() => change(saved)}>Discard</button>}
        <button className="button green" disabled={!dirty || busy || !config.languages.length}>{busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </footer>
  </form>
}

export function Settings({brands}: {brands: string[]}) {
  const [chosen, setChosen] = useState('')
  const brand = chosen || brands[0] || ''
  const {data, error, refresh} = useFeed(brand, () => api.settings(brand), 0)
  return <div className="settings scroll">
    <div className="page-heading spread wrap">
      <h1>Brand settings</h1>
      <select value={brand} aria-label="Brand" onChange={e => setChosen(e.target.value)}>
        {brands.map(b => <option key={b}>{b}</option>)}
      </select>
    </div>
    {error && <Notice retry={refresh}>{error}</Notice>}
    {!brand ? <div className="panel state">Sync shipments to configure a brand.</div> :
      data ? <ConfigForm key={brand} brand={brand} initial={data}/> : !error && <Loading/>}
    <div className="row muted settings-tip"><ShieldCheck/>Opt-outs, address checks and promise restrictions apply across all brands.</div>
  </div>
}
