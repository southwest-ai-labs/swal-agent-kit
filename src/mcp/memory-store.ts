// @swal/agent-kit/mcp — In-memory MCP AuthStore & Fail-Closed RateLimiter (for tests & local bridge)
import type { McpConnection, McpGrant, OAuthAuthCode, PublicMcpConnection } from '../auth/types';
import type { FailClosedRateLimiter, McpAuditRecord, McpAuthStorePort, RateLimitResult } from './types';

export class MemoryRateLimiter implements FailClosedRateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  async check(bucketKey: string, limit: number, windowSec: number, nowMs = Date.now()): Promise<RateLimitResult> {
    const existing = this.windows.get(bucketKey);
    if (!existing || nowMs >= existing.resetAt) {
      this.windows.set(bucketKey, { count: 1, resetAt: nowMs + windowSec * 1000 });
      return { allowed: true, remaining: Math.max(0, limit - 1) };
    }
    if (existing.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
      };
    }
    existing.count += 1;
    return { allowed: true, remaining: Math.max(0, limit - existing.count) };
  }
}

export class MemoryMcpAuthStore implements McpAuthStorePort {
  private readonly masterSwitch = new Map<string, boolean>();
  private readonly codes = new Map<string, OAuthAuthCode>();
  private readonly grants = new Map<string, McpGrant>();
  private readonly connections = new Map<string, McpConnection>();
  private readonly audit: McpAuditRecord[] = [];

  async isMasterEnabled(userId: string): Promise<boolean> {
    return this.masterSwitch.get(userId) ?? true;
  }

  async setMasterEnabled(userId: string, enabled: boolean): Promise<void> {
    this.masterSwitch.set(userId, enabled);
  }

  async saveAuthCode(code: OAuthAuthCode): Promise<void> {
    this.codes.set(code.codeHash, { ...code });
  }

  async consumeAuthCode(codeHash: string, nowMs: number): Promise<OAuthAuthCode | null> {
    const found = this.codes.get(codeHash);
    if (!found || found.usedAt || nowMs > found.expiresAt) {
      return null;
    }
    found.usedAt = nowMs;
    return { ...found };
  }

  async createGrant(grant: McpGrant): Promise<void> {
    this.grants.set(grant.id, { ...grant, scopes: [...grant.scopes] });
  }

  async getGrant(grantId: string): Promise<McpGrant | null> {
    const g = this.grants.get(grantId);
    return g ? { ...g, scopes: [...g.scopes] } : null;
  }

  async revokeGrant(userId: string, grantId: string, revokedAt: string): Promise<boolean> {
    const g = this.grants.get(grantId);
    if (!g || g.userId !== userId) return false;
    g.revokedAt = revokedAt;
    for (const conn of this.connections.values()) {
      if (conn.grantId === grantId && !conn.revokedAt) {
        conn.revokedAt = revokedAt;
      }
    }
    return true;
  }

  async createConnection(conn: McpConnection): Promise<void> {
    this.connections.set(conn.id, { ...conn, scopes: [...conn.scopes] });
  }

  async findConnectionByTokenHash(tokenHash: string): Promise<McpConnection | null> {
    for (const conn of this.connections.values()) {
      if (conn.tokenHash === tokenHash) {
        return { ...conn, scopes: [...conn.scopes] };
      }
    }
    return null;
  }

  async listConnections(userId: string): Promise<PublicMcpConnection[]> {
    return Array.from(this.connections.values())
      .filter((c) => c.userId === userId)
      .map(({ tokenHash: _omit, userId: _u, clientId: _c, ...pub }) => pub);
  }

  async touchConnection(connectionId: string, usedAt: string): Promise<void> {
    const conn = this.connections.get(connectionId);
    if (conn) conn.lastUsedAt = usedAt;
  }

  async revokeConnection(userId: string, connectionId: string, revokedAt: string): Promise<boolean> {
    const conn = this.connections.get(connectionId);
    if (!conn || conn.userId !== userId) return false;
    conn.revokedAt = revokedAt;
    return true;
  }

  async appendAudit(record: McpAuditRecord): Promise<void> {
    this.audit.unshift({ ...record, entityIds: [...record.entityIds] });
  }

  async listAudit(userId: string, limit = 50): Promise<McpAuditRecord[]> {
    return this.audit.filter((a) => a.userId === userId).slice(0, limit);
  }
}
