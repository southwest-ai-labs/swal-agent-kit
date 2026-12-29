// @swal/agent-kit/work — One agent per piece of work: an atomic lease that expires if the agent disappears.
import type { D1DatabaseLike } from '../mcp/d1-store';

export interface WorkLease {
  workId: string;
  holderId: string;
  holderName: string;
  claimedAt: string;
  expiresAt: string;
}

/** Copy into the app's own migrations. */
export const WORK_LEASE_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS agent_work_leases (
  scope_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  holder_id TEXT NOT NULL,
  holder_name TEXT NOT NULL DEFAULT '',
  claimed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (scope_id, work_id)
);`;

const COLUMNS = 'work_id AS workId, holder_id AS holderId, holder_name AS holderName, claimed_at AS claimedAt, expires_at AS expiresAt';

export class D1WorkLeases {
  constructor(private readonly db: D1DatabaseLike) {}

  /** Takes free or expired work, or renews the caller's own lease. A single statement, so two agents never both win. */
  async claim(input: { scopeId: string; workId: string; holderId: string; holderName?: string; ttlSeconds: number; now?: Date }): Promise<{ ok: boolean; lease: WorkLease | null }> {
    if (!Number.isFinite(input.ttlSeconds) || input.ttlSeconds <= 0) throw new Error('ttlSeconds must be positive.');
    const now = input.now ?? new Date();
    const mine = await this.db
      .prepare(
        `INSERT INTO agent_work_leases (scope_id, work_id, holder_id, holder_name, claimed_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (scope_id, work_id) DO UPDATE SET
           claimed_at = CASE WHEN holder_id = excluded.holder_id AND expires_at > excluded.claimed_at THEN claimed_at ELSE excluded.claimed_at END,
           holder_id = excluded.holder_id, holder_name = excluded.holder_name, expires_at = excluded.expires_at
         WHERE holder_id = excluded.holder_id OR expires_at <= excluded.claimed_at
         RETURNING ${COLUMNS}`,
      )
      .bind(input.scopeId, input.workId, input.holderId, input.holderName ?? '', now.toISOString(), new Date(now.getTime() + input.ttlSeconds * 1000).toISOString())
      .first<WorkLease>();
    return mine ? { ok: true, lease: mine } : { ok: false, lease: await this.get(input.scopeId, input.workId, now) };
  }

  /** The current lease, or null when the work is free. */
  async get(scopeId: string, workId: string, now = new Date()): Promise<WorkLease | null> {
    return this.db
      .prepare(`SELECT ${COLUMNS} FROM agent_work_leases WHERE scope_id = ? AND work_id = ? AND expires_at > ?`)
      .bind(scopeId, workId, now.toISOString())
      .first<WorkLease>();
  }

  async active(scopeId: string, now = new Date()): Promise<WorkLease[]> {
    const { results } = await this.db
      .prepare(`SELECT ${COLUMNS} FROM agent_work_leases WHERE scope_id = ? AND expires_at > ? ORDER BY claimed_at`)
      .bind(scopeId, now.toISOString())
      .all<WorkLease>();
    return results ?? [];
  }

  /** Without `holderId` it frees the work no matter who holds it: reserve that for a person. */
  async release(scopeId: string, workId: string, holderId?: string): Promise<void> {
    const statement = holderId === undefined
      ? this.db.prepare('DELETE FROM agent_work_leases WHERE scope_id = ? AND work_id = ?').bind(scopeId, workId)
      : this.db.prepare('DELETE FROM agent_work_leases WHERE scope_id = ? AND work_id = ? AND holder_id = ?').bind(scopeId, workId, holderId);
    await statement.run();
  }
}
