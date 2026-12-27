import { randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, readFileSync } from 'node:fs'
import { parse } from 'dotenv'

const flags: Record<string, string> = {
  '--evaluator': 'EVAL_TMS_API_KEY',
  '--hosted': 'HOSTED_TMS_API_KEY'
}

async function provision(): Promise<string> {
  const response = await fetch('https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'relay-ndr-' + randomUUID().slice(0, 10) })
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
  if (!values[target]) updates.push(target + '=' + await provision())
  if (!args.length) {
    if (!values.RELAY_SECRET) updates.push('RELAY_SECRET=' + randomBytes(32).toString('hex'))
    if (!values.ENABLE_EVAL) updates.push('ENABLE_EVAL=true')
  }
  if (updates.length) {
    const separator = current && !current.endsWith('\n') ? '\n' : ''
    appendFileSync(path, separator + updates.join('\n') + '\n', { mode: 0o600 })
  }
  console.log(target, 'configured in .env. Existing nonempty settings preserved.')
}

setup().catch(() => {
  console.error('Setup failed. Check .env permissions and sandbox availability, then run setup again.')
  process.exitCode = 1
})
