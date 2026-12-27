// Run after npm run build. The only external boundary replaced here is the TMS.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { chromium, type Page } from 'playwright'
import { application } from '../src/app.js'
import { local } from '../src/db/local.js'
import type { Action, Ndr, Tms } from '../src/domain/types.js'

assert(existsSync('dist/client/index.html'), 'Run npm run build before npm run ui-check')
const db = local()
const writes: Action[] = []
const shipments: Ndr[] = Array.from({ length: 55 }, (_, i) => ({
  ndr_id: 'local-' + i, awb: 'UI-' + i, brand: 'Test Shop',
  reason_code: 'CUSTOMER_NOT_REACHABLE', courier_remark: 'No answer',
  attempt_no: 1, attempted_at: new Date().toISOString(), payment_mode: 'COD', cod_amount: 200,
  customer: { name: 'Test Buyer', phone: '', preferred_language: i === 1 ? 'ta' : i === 2 ? 'hi' : 'en' },
  address: { line1: '', city: 'Chennai', pincode: '' },
}))
const tms: Tms = {
  page: async n => ({ items: shipments.slice((n - 1) * 50, n * 50), next: n === 1 ? 2 : null }),
  find: async awb => shipments.find(row => row.awb === awb) || null,
  serviceable: async () => false,
  write: async (_awb, action) => { writes.push(action) },
  applied: async () => false,
  create: async (reason, language) => ({
    ...shipments[0], ndr_id:'test-created', awb:'UI-CREATED', reason_code:reason,
    customer:{...shipments[0].customer, preferred_language:language},
  }),
}
const { app, demo } = application(db, {
  RELAY_SECRET: randomBytes(32).toString('hex'),
  TMS_API_KEY: 'local-fixture',
}, {client: () => tms})
const ingestion = await demo()
await ingestion.step(true)
await ingestion.step(true)
app.use('*', serveStatic({ root: './dist/client' }))
app.get('*', serveStatic({ path: './dist/client/index.html' }))

const mobile = {width:390, height:844}
const desktop = {width:1366, height:820}
async function checkWidth(page: Page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'Unexpected horizontal page overflow')
}
async function send(page: Page, text: string) {
  await page.locator('textarea').fill(text)
  await page.getByRole('button', {name: 'Send message'}).click()
  await page.locator('.bubble').getByText(text, {exact:true}).waitFor()
}

const browser = await chromium.launch(existsSync(chromium.executablePath()) ? {} : {channel:'chrome'})
const server = serve({fetch:app.fetch, hostname:'127.0.0.1', port:0})
try {
  await once(server,'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const context = await browser.newContext({viewport:desktop})
  context.setDefaultTimeout(10_000)
  let browserErrors = 0
  context.on('page', p => p.on('pageerror', () => browserErrors++))
  const desk = await context.newPage()
  await desk.goto('http://127.0.0.1:' + address.port)
  await desk.locator('.thread-head').waitFor()
  await checkWidth(desk)
  assert.equal(await desk.locator('.queue-row').count(), 50)
  await desk.getByRole('button', {name:'Next page'}).click()
  await desk.getByText('51–55 of 55').waitFor()
  await desk.getByRole('button', {name:'Previous page'}).click()
  await desk.getByRole('button', {name:'Filters'}).click()
  await desk.getByLabel('Language', {exact:true}).selectOption('ta')
  await desk.getByRole('button', {name:'Apply filters'}).click()
  await desk.locator('dialog').waitFor({state:'hidden'})
  await desk.locator('.thread-head').getByText('Tamil').waitFor()
  assert.equal(await desk.locator('.queue-row').count(), 1)
  assert.match(await desk.locator('.bubble').first().innerText(), /[\u0b80-\u0bff]/)
  await desk.getByRole('button', {name:'Filters'}).click()
  await desk.getByRole('button', {name:'Clear filters'}).click()
  const search = desk.getByLabel('Search by AWB, brand or customer')
  await search.fill('No matching row')
  await desk.getByText('No matching shipments').waitFor()
  await search.fill('UI-0')
  await desk.locator('.reference').getByText('UI-0', {exact:true}).waitFor()
  console.log('Desktop desk, pagination, Tamil filter and search passed')

  const popup = desk.waitForEvent('popup')
  await desk.getByRole('link', {name:'Open customer chat'}).click()
  const customer = await popup
  await customer.setViewportSize(mobile)
  await customer.locator('.suggestions button').first().click()
  await checkWidth(customer)
  assert.equal(writes.length, 0)
  await customer.getByRole('button', {name:'Yes, correct'}).click()
  await customer.locator('.message.agent').nth(2).waitFor()
  await send(customer, 'Yes')
  assert.deepEqual(writes.map(action => action.type), ['reattempt'])
  await desk.bringToFront()
  await desk.locator('.op-status').filter({hasText:'succeeded'}).waitFor()
  await desk.locator('.timeline').getByText(/TMS succeeded/i).waitFor()
  await desk.locator('.stat').filter({hasText:'Resolved'}).locator('strong').getByText('1', {exact:true}).waitFor()
  console.log('Mobile confirmation, duplicate safety, desk timeline and metrics passed')

  await desk.getByRole('button', {name:'Take over'}).click()
  await desk.getByText('Operator in control').waitFor()
  await send(desk, 'I can help with your shipment.')
  await customer.bringToFront()
  await customer.getByText('I can help with your shipment.').waitFor()
  await send(customer, 'Pay online')
  assert.equal(await customer.locator('.suggestions button').count(), 0)
  await desk.bringToFront()
  await desk.locator('.message.customer').getByText('Pay online').waitFor()
  await desk.getByRole('button', {name:'Return to agent'}).click()
  await desk.getByRole('button', {name:'Take over'}).waitFor()
  await customer.bringToFront()
  await send(customer, 'STOP')
  await customer.locator('.opted').waitFor()
  assert.deepEqual(writes.map(action => action.type), ['reattempt','opt_out'])
  await customer.close()
  await desk.bringToFront()
  await desk.getByText('Messaging stopped').waitFor()
  assert(await desk.locator('textarea').isDisabled())
  console.log('Human takeover, manual reply, handback and opt-out passed')

  await desk.getByRole('link', {name:'Analytics'}).click()
  await desk.getByText('Cost per rescue').waitFor()
  await desk.getByRole('link', {name:'Settings'}).click()
  await desk.getByRole('button', {name:'Formal'}).click()
  await desk.getByRole('button', {name:'Save changes'}).click()
  await desk.getByText('Saved for Test Shop').waitFor()
  await desk.getByRole('link', {name:'Shipments'}).click()
  await desk.getByRole('button', {name:'Test shipment'}).click()
  const dialog = desk.getByRole('dialog', {name:'Test shipment'})
  await dialog.getByLabel('Delivery issue').selectOption('COD_NOT_READY')
  await dialog.getByLabel('Language').selectOption('hi')
  await dialog.getByRole('button', {name:'Create shipment'}).click()
  await desk.locator('.reference').getByText('UI-CREATED').waitFor()
  await desk.locator('.issue').getByText('Cash unavailable').waitFor()
  assert.match(await desk.locator('.bubble').first().innerText(), /[\u0900-\u097f]/)
  console.log('New Hindi test shipment and direct inbox navigation passed')
  await desk.getByRole('link', {name:'Shipments'}).click()
  await desk.locator('table tbody .link').first().click()
  await desk.setViewportSize(mobile)
  await desk.getByLabel('Show shipment details').click()
  await desk.locator('.timeline').waitFor()
  await checkWidth(desk)
  await desk.getByLabel('Close details').click()
  await desk.getByLabel('Back to inbox').click()
  await desk.locator('.queue-row').first().waitFor()
  await checkWidth(desk)
  assert.equal(browserErrors, 0, 'Uncaught page error')
  console.log('Analytics, settings save, shipment navigation and mobile inbox passed')
} finally {
  await browser.close()
  server.close()
  db.close()
}
