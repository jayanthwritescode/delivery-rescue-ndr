import { randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { TmsClient } from '../src/integrations/tms-client.js'
import { fingerprint } from '../src/services/privacy.js'

const flags: Record<string, string> = {
  '--evaluator': 'EVAL_TMS_API_KEY',
  '--hosted': 'HOSTED_TMS_API_KEY',
}

async function provision(): Promise<string> {
  const response = await fetch('https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'relay-ndr-' + randomUUID().slice(0, 10) }),
  })
  if (!response.ok) throw new Error('Sandbox tenant provisioning failed')
  const data = await response.json()
  if (typeof data.api_key !== 'string' || !/^[\w.-]+$/.test(data.api_key)) {
    throw new Error('Unexpected tenant response')
  }
  return data.api_key
}

async function setup() {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && !Object.hasOwn(flags, args[0]))) {
    console.error('Usage: npm run setup [-- --evaluator | -- --hosted]')
    process.exitCode = 1
    return
  }
  const target = args.length ? flags[args[0]] : 'TMS_API_KEY'
  const path = '.env'
  if (existsSync(path)) chmodSync(path, 0o600)
  const current = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const values = parse(current)
  const updates: string[] = []
  if (!values[target]) {
    values[target] = await provision()
    updates.push(target + '=' + values[target])
  }
  if (!args.length) {
    if (!values.RELAY_SECRET) updates.push('RELAY_SECRET=' + randomBytes(32).toString('hex'))
    if (!values.ENABLE_EVAL) updates.push('ENABLE_EVAL=true')
  }
  if (updates.length) {
    const separator = current && !current.endsWith('\n') ? '\n' : ''
    appendFileSync(path, separator + updates.join('\n') + '\n', { mode: 0o600 })
  }
  if (args[0] === '--evaluator' && !values.SANDBOX_SHARED_PHONE_DIGEST) {
    // Distinct sandbox-created shipments share a placeholder contact. Discover
    // it from two disposable fixtures; never publish or print the phone.
    const client = new TmsClient(values[target])
    const first = await client.create('CUSTOMER_NOT_REACHABLE', 'en')
    const second = await client.create('COD_NOT_READY', 'ta')
    if (first.customer.phone && first.customer.phone === second.customer.phone) {
      appendFileSync(
        path,
        '\nSANDBOX_SHARED_PHONE_DIGEST=' + (await fingerprint(first.customer.phone)) + '\n',
      )
    }
  }
  console.log(target, 'configured in .env. Existing nonempty settings preserved.')
}

setup().catch(() => {
  console.error('Setup failed. Check .env permissions and sandbox availability, then run setup again.')
  process.exitCode = 1
})
