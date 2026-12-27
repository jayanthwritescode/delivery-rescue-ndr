import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Sql, Query } from './sql.js'

export function local(path = ':memory:'): Sql & { close(): void } {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)',
  )
  for (const name of readdirSync('drizzle')
    .filter((x) => x.endsWith('.sql'))
    .sort()) {
    db.exec('BEGIN IMMEDIATE')
    try {
      if (!db.prepare('SELECT name FROM migrations WHERE name=?').get(name)) {
        db.exec(readFileSync('drizzle/' + name, 'utf8'))
        db.prepare('INSERT INTO migrations VALUES (?)').run(name)
      }
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  const run = ([sql, ...args]: Query) => Number(db.prepare(sql).run(...args).changes)
  return {
    close: () => db.close(),
    async first<T>(sql: string, ...args: QueryTail) {
      return db.prepare(sql).get(...args) as T | undefined
    },
    async all<T>(sql: string, ...args: QueryTail) {
      return db.prepare(sql).all(...args) as T[]
    },
    async run(...q) {
      return run(q)
    },
    async batch(qs) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const changes = qs.map(run)
        db.exec('COMMIT')
        return changes
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
  }
}
type QueryTail = (number | string | null)[]
