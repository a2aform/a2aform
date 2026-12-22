import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { D1Database, D1PreparedStatement, D1Result } from "./d1-client.ts";

export type BatchFaultHook = (sql: string, params: unknown[], index: number) => void;

class SqlitePreparedStatement implements D1PreparedStatement {
  readonly sql: string;
  readonly params: unknown[];
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync, sql: string, params: unknown[] = []) {
    this.#db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqlitePreparedStatement(this.#db, this.sql, values);
  }

  #normalizeParam(v: unknown): string | number | bigint | Uint8Array | null {
    if (v === undefined || v === null) return null;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "string" || typeof v === "number" || typeof v === "bigint") return v;
    if (v instanceof Uint8Array) return v;
    return JSON.stringify(v);
  }

  executeSync<T = Record<string, unknown>>(): D1Result<T> {
    const stmt = this.#db.prepare(this.sql);
    const bound = this.params.map((p) => this.#normalizeParam(p));
    const trimmed = this.sql.trimStart().toUpperCase();
    const returnsRows =
      trimmed.startsWith("SELECT") ||
      trimmed.startsWith("WITH") ||
      trimmed.startsWith("PRAGMA") ||
      trimmed.includes(" RETURNING ");

    if (returnsRows) {
      const rows = stmt.all(...bound) as T[];
      return {
        results: rows,
        success: true,
        meta: { changes: 0, rows_read: rows.length, rows_written: 0 },
      };
    }

    const res = stmt.run(...bound);
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(res.changes ?? 0),
        last_row_id: Number(res.lastInsertRowid ?? 0),
        rows_written: Number(res.changes ?? 0),
      },
    };
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const res = this.executeSync<Record<string, unknown>>();
    const row = res.results[0];
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] as T) ?? null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  async run(): Promise<D1Result> {
    return this.executeSync();
  }
}

/**
 * Local in-memory (or file-backed) D1Database adapter powered by Node 24's node:sqlite.
 * Enforces PRAGMA foreign_keys = ON and executes batch() atomically inside BEGIN IMMEDIATE ... COMMIT.
 */
export class SqliteD1Database implements D1Database {
  readonly raw: DatabaseSync;
  faultHook: BatchFaultHook | null = null;

  constructor(filename = ":memory:") {
    this.raw = new DatabaseSync(filename);
    this.raw.exec("PRAGMA foreign_keys = ON;");
  }

  prepare(query: string): D1PreparedStatement {
    return new SqlitePreparedStatement(this.raw, query);
  }

  async batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    this.raw.exec("BEGIN IMMEDIATE;");
    try {
      for (let i = 0; i < statements.length; i += 1) {
        const stmt = statements[i] as SqlitePreparedStatement;
        if (this.faultHook) {
          this.faultHook(stmt.sql, stmt.params, i);
        }
        results.push(stmt.executeSync<T>());
      }
      this.raw.exec("COMMIT;");
      return results;
    } catch (err) {
      try {
        this.raw.exec("ROLLBACK;");
      } catch {
        // ignore rollback error if already rolled back
      }
      throw err;
    }
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    const start = performance.now();
    this.raw.exec(query);
    return { count: 1, duration: performance.now() - start };
  }

  close(): void {
    this.raw.close();
  }
}

/**
 * Applies all *.sql migration files in a directory in lexicographical order.
 */
export function applyMigrations(db: SqliteD1Database, migrationsDir: string): string[] {
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    db.raw.exec(sql);
  }
  return files;
}
