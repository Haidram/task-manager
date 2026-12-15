import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/** Minimal D1 stand-in over node:sqlite, so tests run the real migrations and SQL. Foreign keys are on, as in D1. */
export function createD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');

  const exec = (sql: string, params: SQLInputValue[]) => {
    const stmt = sqlite.prepare(sql);
    if (stmt.columns().length) return stmt.all(...params) as Record<string, unknown>[];
    stmt.run(...params);
    return [];
  };

  class Statement {
    constructor(
      readonly sql: string,
      readonly params: SQLInputValue[] = [],
    ) {}
    bind(...params: SQLInputValue[]) {
      return new Statement(this.sql, params);
    }
    async all() {
      return { results: exec(this.sql, this.params), success: true, meta: {} };
    }
    async run() {
      const stmt = sqlite.prepare(this.sql);
      if (stmt.columns().length) return this.all();
      const { changes } = stmt.run(...this.params);
      return { results: [], success: true, meta: { changes: Number(changes) } };
    }
    async first() {
      return exec(this.sql, this.params)[0] ?? null;
    }
  }

  const d1 = {
    prepare: (sql: string) => new Statement(sql),
    /** Like D1: all statements in one transaction. */
    async batch(statements: Statement[]) {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((s) => {
          const stmt = sqlite.prepare(s.sql);
          if (stmt.columns().length) return { results: stmt.all(...s.params) as Record<string, unknown>[], success: true, meta: {} };
          const { changes } = stmt.run(...s.params);
          return { results: [], success: true, meta: { changes: Number(changes) } };
        });
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
  /** Rows inserted, updated or deleted so far (what D1 bills as rows written, minus index writes). */
  const rowsWritten = () => Number((sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
  return { d1: d1 as unknown as D1Database, sqlite, rowsWritten };
}
