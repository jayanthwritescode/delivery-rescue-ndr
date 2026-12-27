import { type Desk } from './orchestrator.js'
import { TmsError } from '../integrations/tms-client.js'
import type { Dashboard } from '../web-api.js'

interface Progress {
  next_page: number | null
  next_sync: number
  last_sync: number | null
  lease_until: number
  pages: number
  error: string | null
}
export class Ingestion {
  constructor(
    readonly desk: Desk,
    readonly tenant: string,
    readonly pollMinutes = 15,
    readonly exclude: string[] = [],
  ) {}
  private async progress() {
    return (await this.desk.store.db.first<Progress>(
      'SELECT next_page,next_sync,last_sync,lease_until,pages,error FROM tenants WHERE id=?',
      this.tenant,
    ))!
  }
  async status(): Promise<Dashboard['sync']> {
    const row = await this.progress()
    return {
      running: !row.error && (row.next_page !== null || row.lease_until > this.desk.now()),
      last: row.last_sync ? new Date(row.last_sync).toISOString() : null,
      page: row.pages,
      error: row.error,
      connected: !!row.last_sync && !row.error,
    }
  }
  // One lease per page. A crash after insertion replays that page harmlessly.
  async step(force = false) {
    const { store, now } = this.desk
    const start = now()
    const lease = start + 100_000
    const changed = await store.db.run(
      `UPDATE tenants SET lease_until=?,error=NULL
      WHERE id=? AND lease_until<=? AND (next_sync<=? OR ?=1)`,
      lease,
      this.tenant,
      start,
      start,
      Number(force),
    )
    if (!changed) return false
    try {
      const row = await this.progress()
      const page = row.next_page ?? 1
      const tms = this.desk.client(await store.key(this.tenant))
      const { items, next } = await tms.page(page)
      await this.desk.ingest(
        this.tenant,
        items.filter((x) => !this.exclude.includes(x.awb)),
      )
      const due = now() + (next === null ? this.pollMinutes * 60000 : 3500)
      await store.db.run(
        `UPDATE tenants SET lease_until=0,next_page=?,last_sync=?,pages=?,next_sync=?
        WHERE id=? AND lease_until=?`,
        next,
        now(),
        page,
        due,
        this.tenant,
        lease,
      )
      return next !== null
    } catch (error) {
      const reason =
        error instanceof TmsError ? 'TMS unavailable (' + error.status + ')' : 'Sync interrupted'
      await store.db.run(
        'UPDATE tenants SET lease_until=0,error=?,next_sync=? WHERE id=? AND lease_until=?',
        reason,
        now() + 30_000,
        this.tenant,
        lease,
      )
      return false
    }
  }
}
