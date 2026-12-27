import { readFileSync, writeFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { TmsClient } from '../src/integrations/tms-client.js'
import { local } from '../src/db/local.js'

const rows = readFileSync('.local/pilot/sample_conversations.jsonl', 'utf8').trim().split('\n')
const pins = new Set(['999999', '110001', '600001', '400001'])
for (const line of rows) {
  const turns: string[] = JSON.parse(line).customer_turns
  for (const pin of turns.flatMap((t) => t.match(/\b[1-9]\d{5}\b/g) ?? [])) pins.add(pin)
}
const env = parse(readFileSync('.env'))
const db = local(env.DATABASE_PATH ?? '.local/relay.sqlite')
const client = new TmsClient(env.TMS_API_KEY, { db })
const results: Record<string, boolean> = {}
for (const pin of [...pins].sort()) results[pin] = await client.serviceable(pin)
writeFileSync('tests/fixtures/serviceability.json', JSON.stringify(results, null, 2) + '\n')
db.close()
console.log('Verified', pins.size, 'distinct pincodes against Dellivery')
