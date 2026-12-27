export type Value = string | number | null
export type Query = [string, ...Value[]]
export interface Sql {
  all<T>(...query: Query): Promise<T[]>
  first<T>(...query: Query): Promise<T | undefined>
  run(...query: Query): Promise<number>
  /** Execute atomically, returning changed row counts in statement order. */
  batch(queries: Query[]): Promise<number[]>
}
interface Statement {
  bind(...args: Value[]): Statement
  all<T>(): Promise<{ results: T[] }>
  run(): Promise<{ meta: { changes: number } }>
}
export interface D1 {
  prepare(sql: string): Statement
  batch(statements: Statement[]): Promise<{ meta: { changes: number } }[]>
}
export function remote(db: D1): Sql {
  const prepare = ([sql, ...args]: Query) => (args.length ? db.prepare(sql).bind(...args) : db.prepare(sql))
  return {
    async all<T>(...q: Query) {
      return (await prepare(q).all<T>()).results
    },
    async first<T>(...q: Query) {
      return (await prepare(q).all<T>()).results[0]
    },
    async run(...q) {
      return (await prepare(q).run()).meta.changes
    },
    async batch(qs) {
      return qs.length ? (await db.batch(qs.map(prepare))).map((r) => r.meta.changes) : []
    },
  }
}
