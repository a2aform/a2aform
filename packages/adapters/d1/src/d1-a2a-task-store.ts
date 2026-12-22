import type { D1Database } from "./d1-client.ts";
import type { A2ATaskStore, StoredA2ATask } from "../../a2a/src/server.ts";

/**
 * D1-backed A2A v1.0.1 task persistence (migration 0003 a2a_tasks table).
 * Preserves terminal task immutability and task lookup across Worker isolates.
 */
export class D1A2ATaskStore implements A2ATaskStore {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async get(taskId: string): Promise<StoredA2ATask | null> {
    const row = await this.#db
      .prepare("SELECT payload_json FROM a2a_tasks WHERE task_id = ?1")
      .bind(taskId)
      .first<{ payload_json: string }>();
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json) as StoredA2ATask;
    } catch {
      return null;
    }
  }

  async set(taskId: string, record: StoredA2ATask): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await this.#db
      .prepare(
        `INSERT INTO a2a_tasks (task_id, tenant_id, context_id, principal_id, case_id, state, payload_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
         ON CONFLICT(task_id) DO UPDATE SET
           case_id = excluded.case_id,
           state = excluded.state,
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`,
      )
      .bind(
        taskId,
        record.tenantId,
        record.task.contextId,
        record.ownerPrincipalId,
        record.caseId ?? null,
        record.task.status.state,
        JSON.stringify(record),
        now,
      )
      .run();
  }
}
