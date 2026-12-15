import { Miniflare } from 'miniflare';

/**
 * A real local D1 (workerd, via Miniflare) wrapped so every query's meta.rows_read / rows_written is added up.
 * These counters come from the same engine as production D1, so the numbers are measured, not estimated.
 */
export async function measuredD1() {
  const mf = new Miniflare({
    workers: [
      {
        config: {
          name: 'measure',
          compatibilityDate: '2026-09-23',
          manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("") } }' } } },
          env: { DB: { type: 'd1', id: 'measure' } },
        },
      },
    ],
  } as never);
  const raw = (await mf.getD1Database('DB')) as unknown as D1Database;
  const totals = { read: 0, written: 0, queries: 0, sizeAfter: 0 };
  const add = (meta: { rows_read?: number; rows_written?: number; size_after?: number } | undefined) => {
    totals.read += meta?.rows_read ?? 0;
    totals.written += meta?.rows_written ?? 0;
    if (meta?.size_after) totals.sizeAfter = meta.size_after;
  };
  class Stmt {
    constructor(readonly inner: D1PreparedStatement) {}
    bind(...args: unknown[]) {
      return new Stmt(this.inner.bind(...args));
    }
    async all() {
      totals.queries++;
      const r = await this.inner.all();
      add(r.meta);
      return r;
    }
    async run() {
      return this.all();
    }
    async first(col?: string) {
      const r = await this.all();
      const row = (r.results[0] ?? null) as Record<string, unknown> | null;
      return col ? (row?.[col] ?? null) : row;
    }
  }
  const d1 = {
    prepare: (sql: string) => new Stmt(raw.prepare(sql)),
    async batch(list: Stmt[]) {
      totals.queries++;
      const rs = await raw.batch(list.map((s) => s.inner));
      for (const r of rs) add(r.meta);
      return rs;
    },
  } as unknown as D1Database;

  /** Run `fn` and return what it cost: rows read/written, D1 round trips, and Node CPU ms (an upper bound for Worker CPU). */
  async function measure<T>(fn: () => Promise<T>) {
    const before = { ...totals };
    const cpu = process.cpuUsage();
    const value = await fn();
    const used = process.cpuUsage(cpu);
    return {
      value,
      read: totals.read - before.read,
      written: totals.written - before.written,
      queries: totals.queries - before.queries,
      cpuMs: Math.round(((used.user + used.system) / 1000) * 10) / 10,
    };
  }
  return { d1, raw, mf, totals, measure };
}
