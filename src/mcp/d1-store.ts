// @swal/agent-kit/mcp — Shared Cloudflare D1 stores for Central SWAL IdP & Per-App Resource Servers
import type {
  McpConnection,
  McpGrant,
  OAuthAuthCode,
  PublicMcpConnection,
} from '../auth/types';
import type {
  FailClosedRateLimiter,
  McpAuditRecord,
  McpAuthStorePort,
  RateLimitResult,
} from './types';

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success?: boolean; meta?: { changes?: number } }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

/**
 * Shared Fail-Closed D1 Rate Limiter for both Central SWAL IdP and Per-App MCP Resource Servers.
 */
export class D1RateLimiter implements FailClosedRateLimiter {
  constructor(private readonly db: D1DatabaseLike) {}

  async check(
    bucketKey: string,
    limit: number,
    windowSec: number,
    nowMs = Date.now(),
  ): Promise<RateLimitResult> {
    const row = await this.db
      .prepare('SELECT hits, reset_at FROM mcp_rate_limits WHERE bucket_key = ?')
      .bind(bucketKey)
      .first<{ hits: number; reset_at: number }>();

    if (!row || nowMs >= row.reset_at) {
      const resetAt = nowMs + windowSec * 1000;
      await this.db
        .prepare(
          'INSERT INTO mcp_rate_limits (bucket_key, hits, reset_at) VALUES (?, 1, ?) ON CONFLICT(bucket_key) DO UPDATE SET hits = 1, reset_at = excluded.reset_at',
        )
        .bind(bucketKey, resetAt)
        .run();
      return { allowed: true, remaining: Math.max(0, limit - 1) };
    }

    if (row.hits >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((row.reset_at - nowMs) / 1000)),
      };
    }

    await this.db
      .prepare('UPDATE mcp_rate_limits SET hits = hits + 1 WHERE bucket_key = ?')
      .bind(bucketKey)
      .run();
    return { allowed: true, remaining: Math.max(0, limit - (row.hits + 1)) };
  }
}

/**
 * Lightweight per-app Resource Server audit & snapshot store (ZERO user/passkey tables).
 */
export class D1ResourceServerStore {
  constructor(private readonly db: D1DatabaseLike) {}

  async readNamespace<T>(swalUserId: string, namespace: string, fallback: T): Promise<T> {
    const row = await this.db
      .prepare('SELECT payload_json FROM mcp_scoped_snapshots WHERE swal_user_id = ? AND namespace = ?')
      .bind(swalUserId, namespace)
      .first<{ payload_json: string }>();
    if (!row) return fallback;
    try {
      return JSON.parse(row.payload_json) as T;
    } catch {
      return fallback;
    }
  }

  async writeNamespace(swalUserId: string, namespace: string, data: unknown, nowIso = new Date().toISOString()): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO mcp_scoped_snapshots (swal_user_id, namespace, payload_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(swal_user_id, namespace) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      )
      .bind(swalUserId, namespace, JSON.stringify(data), nowIso)
      .run();
  }

  async purgeUserSnapshots(swalUserId: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM mcp_scoped_snapshots WHERE swal_user_id = ?')
      .bind(swalUserId)
      .run();
  }

  async appendAudit(record: McpAuditRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO mcp_audit_log
         (audit_id, swal_user_id, connection_id, client_name, tool_name, scope_used, risk, status, entity_ids_json, timestamp, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.id,
        record.userId,
        record.connectionId,
        record.clientName,
        record.toolName,
        record.scopeUsed,
        record.risk,
        record.status,
        JSON.stringify(record.entityIds),
        record.timestamp,
        record.note ?? null,
      )
      .run();
  }

  async listAudit(swalUserId: string, limit = 50): Promise<McpAuditRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM mcp_audit_log WHERE swal_user_id = ? ORDER BY timestamp DESC LIMIT ?')
      .bind(swalUserId, limit)
      .all<Record<string, unknown>>();
    return (res.results ?? []).map((row) => ({
      id: String(row.audit_id),
      userId: String(row.swal_user_id),
      connectionId: row.connection_id ? String(row.connection_id) : null,
      clientName: String(row.client_name),
      toolName: String(row.tool_name),
      scopeUsed: row.scope_used ? String(row.scope_used) : null,
      risk: String(row.risk),
      status: row.status as McpAuditRecord['status'],
      entityIds: JSON.parse(String(row.entity_ids_json)) as string[],
      timestamp: String(row.timestamp),
      note: row.note ? String(row.note) : undefined,
    }));
  }
}

/**
 * Full D1 Auth Store for the single Central SWAL Authorization Server (id.swal.network)
 * or standalone deployments.
 */
export class D1McpAuthStore implements McpAuthStorePort {
  constructor(private readonly db: D1DatabaseLike) {}

  async isMasterEnabled(userId: string): Promise<boolean> {
    const row = await this.db
      .prepare('SELECT master_enabled FROM mcp_users WHERE user_id = ?')
      .bind(userId)
      .first<{ master_enabled: number }>();
    return row ? row.master_enabled === 1 : false;
  }

  async setMasterEnabled(userId: string, enabled: boolean): Promise<void> {
    await this.db
      .prepare('UPDATE mcp_users SET master_enabled = ?, updated_at = ? WHERE user_id = ?')
      .bind(enabled ? 1 : 0, Date.now(), userId)
      .run();
  }

  async saveAuthCode(code: OAuthAuthCode): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO mcp_oauth_codes
         (code_hash, user_id, client_id, client_name, redirect_uri, scopes_json, allow_direct_write, code_challenge, code_challenge_method, expires_at, used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .bind(
        code.codeHash,
        code.userId,
        code.clientId,
        code.clientName,
        code.redirectUri,
        JSON.stringify(code.scopes),
        code.allowDirectWrite ? 1 : 0,
        code.codeChallenge,
        code.codeChallengeMethod,
        code.expiresAt,
      )
      .run();
  }

  async consumeAuthCode(codeHash: string, nowMs: number): Promise<OAuthAuthCode | null> {
    const row = await this.db
      .prepare('SELECT * FROM mcp_oauth_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?')
      .bind(codeHash, nowMs)
      .first<Record<string, unknown>>();
    if (!row) return null;

    const res = await this.db
      .prepare('UPDATE mcp_oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')
      .bind(nowMs, codeHash)
      .run();
    if (res.meta && res.meta.changes === 0) return null;

    return {
      codeHash: String(row.code_hash),
      userId: String(row.user_id),
      clientId: String(row.client_id),
      clientName: String(row.client_name),
      redirectUri: String(row.redirect_uri),
      scopes: JSON.parse(String(row.scopes_json)) as string[],
      allowDirectWrite: Number(row.allow_direct_write) === 1,
      codeChallenge: String(row.code_challenge),
      codeChallengeMethod: 'S256',
      expiresAt: Number(row.expires_at),
      usedAt: nowMs,
    };
  }

  async createGrant(grant: McpGrant): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO mcp_grants (grant_id, user_id, client_id, client_name, scopes_json, allow_direct_write, privacy_mode, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .bind(
        grant.id,
        grant.userId,
        grant.clientId,
        grant.clientName,
        JSON.stringify(grant.scopes),
        grant.allowDirectWrite ? 1 : 0,
        grant.privacyMode,
        grant.createdAt,
      )
      .run();
  }

  async getGrant(grantId: string): Promise<McpGrant | null> {
    const row = await this.db
      .prepare('SELECT * FROM mcp_grants WHERE grant_id = ?')
      .bind(grantId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: String(row.grant_id),
      userId: String(row.user_id),
      clientId: String(row.client_id),
      clientName: String(row.client_name),
      scopes: JSON.parse(String(row.scopes_json)) as string[],
      allowDirectWrite: Number(row.allow_direct_write) === 1,
      privacyMode: row.privacy_mode === 'scoped-mcp-cloud' ? 'scoped-mcp-cloud' : 'strict-e2ee',
      createdAt: String(row.created_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    };
  }

  async revokeGrant(userId: string, grantId: string, revokedAt: string): Promise<boolean> {
    await this.db
      .prepare('UPDATE mcp_grants SET revoked_at = ? WHERE grant_id = ? AND user_id = ?')
      .bind(revokedAt, grantId, userId)
      .run();
    await this.db
      .prepare('UPDATE mcp_connections SET revoked_at = ? WHERE grant_id = ? AND user_id = ? AND revoked_at IS NULL')
      .bind(revokedAt, grantId, userId)
      .run();
    return true;
  }

  async createConnection(conn: McpConnection): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO mcp_connections
         (connection_id, grant_id, user_id, client_id, client_name, device_label, token_hash, scopes_json, allow_direct_write, created_at, expires_at, last_used_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .bind(
        conn.id,
        conn.grantId,
        conn.userId,
        conn.clientId,
        conn.clientName,
        conn.deviceLabel,
        conn.tokenHash,
        JSON.stringify(conn.scopes),
        conn.allowDirectWrite ? 1 : 0,
        conn.createdAt,
        conn.expiresAt,
      )
      .run();
  }

  async findConnectionByTokenHash(tokenHash: string): Promise<McpConnection | null> {
    const row = await this.db
      .prepare('SELECT * FROM mcp_connections WHERE token_hash = ?')
      .bind(tokenHash)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: String(row.connection_id),
      grantId: String(row.grant_id),
      userId: String(row.user_id),
      clientId: String(row.client_id),
      clientName: String(row.client_name),
      deviceLabel: String(row.device_label),
      tokenHash: String(row.token_hash),
      scopes: JSON.parse(String(row.scopes_json)) as string[],
      allowDirectWrite: Number(row.allow_direct_write) === 1,
      createdAt: String(row.created_at),
      expiresAt: String(row.expires_at),
      lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    };
  }

  async listConnections(userId: string): Promise<PublicMcpConnection[]> {
    const res = await this.db
      .prepare('SELECT * FROM mcp_connections WHERE user_id = ? ORDER BY created_at DESC')
      .bind(userId)
      .all<Record<string, unknown>>();
    return (res.results ?? []).map((row) => ({
      id: String(row.connection_id),
      grantId: String(row.grant_id),
      clientName: String(row.client_name),
      deviceLabel: String(row.device_label),
      scopes: JSON.parse(String(row.scopes_json)) as string[],
      allowDirectWrite: Number(row.allow_direct_write) === 1,
      createdAt: String(row.created_at),
      expiresAt: String(row.expires_at),
      lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    }));
  }

  async touchConnection(connectionId: string, usedAt: string): Promise<void> {
    await this.db
      .prepare('UPDATE mcp_connections SET last_used_at = ? WHERE connection_id = ?')
      .bind(usedAt, connectionId)
      .run();
  }

  async revokeConnection(userId: string, connectionId: string, revokedAt: string): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE mcp_connections SET revoked_at = ? WHERE connection_id = ? AND user_id = ?')
      .bind(revokedAt, connectionId, userId)
      .run();
    return !res.meta || (res.meta.changes ?? 0) > 0;
  }

  async appendAudit(record: McpAuditRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO mcp_audit_log
         (audit_id, user_id, connection_id, client_name, tool_name, scope_used, risk, status, entity_ids_json, timestamp, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.id,
        record.userId,
        record.connectionId,
        record.clientName,
        record.toolName,
        record.scopeUsed,
        record.risk,
        record.status,
        JSON.stringify(record.entityIds),
        record.timestamp,
        record.note ?? null,
      )
      .run();
  }

  async listAudit(userId: string, limit = 50): Promise<McpAuditRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM mcp_audit_log WHERE user_id = ? ORDER BY timestamp DESC LIMIT ?')
      .bind(userId, limit)
      .all<Record<string, unknown>>();
    return (res.results ?? []).map((row) => ({
      id: String(row.audit_id),
      userId: String(row.user_id),
      connectionId: row.connection_id ? String(row.connection_id) : null,
      clientName: String(row.client_name),
      toolName: String(row.tool_name),
      scopeUsed: row.scope_used ? String(row.scope_used) : null,
      risk: String(row.risk),
      status: row.status as McpAuditRecord['status'],
      entityIds: JSON.parse(String(row.entity_ids_json)) as string[],
      timestamp: String(row.timestamp),
      note: row.note ? String(row.note) : undefined,
    }));
  }
}
