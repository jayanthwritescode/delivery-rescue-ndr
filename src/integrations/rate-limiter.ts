import type { Sql } from '../db/sql.js'
import { fingerprint } from '../services/privacy.js'

// For CLI tools and tests only. Hosted callers supply a shared SQL database.
const ephemeral = new Map<string, { cooldown: number; slots: number[] }>()
const minute = 60_000

/** A slot is recorded before starting fetch, including each retry. */
export class RateLimiter {
  private readonly account: Promise<string>

  constructor(apiKey: string, private readonly db?: Sql) {
    this.account = fingerprint(apiKey)
  }

  async blockUntil(timestamp: number) {
    const id = await this.account
    if (this.db) {
      await this.db.run('INSERT INTO tms_limits VALUES (?, 1, ?)', id, timestamp)
    } else {
      const usage = ephemeral.get(id) ?? { cooldown: 0, slots: [] }
      usage.cooldown = Math.max(usage.cooldown, timestamp)
      ephemeral.set(id, usage)
    }
  }

  // Return zero if reserved, otherwise the milliseconds to wait before
  // competing for the slot again. Keep ten interactive slots free per key.
  async reserve(now: number, background = false): Promise<number> {
    const id = await this.account
    const limit = background ? 20 : 30
    if (!this.db) {
      const usage = ephemeral.get(id) ?? { cooldown: 0, slots: [] }
      usage.slots = usage.slots.filter(expiry => expiry > now)
      const resume = Math.max(now, usage.cooldown, usage.slots.at(-limit) ?? 0)
      if (resume === now) usage.slots.push(now + minute)
      ephemeral.set(id, usage)
      return resume - now
    }
    // One conditional insert, so two workers can't claim the same last slot.
    const reserve = `
      INSERT INTO tms_limits (account, cooldown, expires)
      SELECT ?, 0, ? WHERE NOT EXISTS (
        SELECT 1 FROM tms_limits WHERE account = ? AND cooldown = 1 AND expires > ?
      ) AND (
        SELECT COUNT(*) FROM tms_limits WHERE account = ? AND cooldown = 0 AND expires > ?
      ) < ?
    `
    const [, reserved] = await this.db.batch([
      ['DELETE FROM tms_limits WHERE expires <= ?', now],
      [reserve, id, now + minute, id, now, id, now, limit]
    ])
    if (reserved) return 0
    const row = await this.db.first<{ cooldown: number | null; slot: number | null }>(`
      SELECT (SELECT MAX(expires) FROM tms_limits WHERE account = ? AND cooldown = 1) AS cooldown,
        (SELECT expires FROM tms_limits WHERE account = ? AND cooldown = 0
          ORDER BY expires DESC LIMIT 1 OFFSET ?) AS slot
    `, id, id, limit - 1)
    return Math.max(1, (row?.cooldown ?? 0) - now, (row?.slot ?? 0) - now)
  }
}
