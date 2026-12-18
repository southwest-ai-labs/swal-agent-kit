// @swal/agent-kit/mcp — Portable Streamable HTTP MCP types, multi-connection store & fail-closed rate limiter
import type { McpConnection, McpGrant, OAuthAuthCode, PublicMcpConnection } from '../auth/types';

export const SUPPORTED_MCP_PROTOCOLS = ['2025-11-25', '2025-06-18'] as const;
export type SupportedMcpProtocol = (typeof SUPPORTED_MCP_PROTOCOLS)[number];

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec?: number;
}

/**
 * Rate limiter MUST fail closed: if check() throws, callers must deny the request.
 */
export interface FailClosedRateLimiter {
  check(bucketKey: string, limit: number, windowSec: number, nowMs?: number): Promise<RateLimitResult>;
}

export interface McpAuditRecord {
  id: string;
  userId: string;
  connectionId: string | null;
  clientName: string;
  toolName: string;
  scopeUsed: string | null;
  risk: string;
  status: 'ok' | 'proposed' | 'denied' | 'error';
  entityIds: string[];
  timestamp: string;
  note?: string;
}

export interface McpAuthStorePort {
  isMasterEnabled(userId: string): Promise<boolean>;
  setMasterEnabled(userId: string, enabled: boolean): Promise<void>;

  saveAuthCode(code: OAuthAuthCode): Promise<void>;
  consumeAuthCode(codeHash: string, nowMs: number): Promise<OAuthAuthCode | null>;

  createGrant(grant: McpGrant): Promise<void>;
  getGrant(grantId: string): Promise<McpGrant | null>;
  revokeGrant(userId: string, grantId: string, revokedAt: string): Promise<boolean>;

  createConnection(conn: McpConnection): Promise<void>;
  findConnectionByTokenHash(tokenHash: string): Promise<McpConnection | null>;
  listConnections(userId: string): Promise<PublicMcpConnection[]>;
  touchConnection(connectionId: string, usedAt: string): Promise<void>;
  revokeConnection(userId: string, connectionId: string, revokedAt: string): Promise<boolean>;

  appendAudit(record: McpAuditRecord): Promise<void>;
  listAudit(userId: string, limit?: number): Promise<McpAuditRecord[]>;
}
