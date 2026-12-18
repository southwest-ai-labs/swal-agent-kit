// @swal/agent-kit/mcp — Portable MCP Streamable HTTP & OAuth 2.1 PKCE server engine
import { randomToken, sha256Hex, verifyPkceS256 } from '../auth/pkce';
import type { McpConnection, McpGrant, SyncPrivacyMode } from '../auth/types';
import type { ActionRegistry } from '../registry';
import { isPlainObject, newId } from '../safety';
import {
  SUPPORTED_MCP_PROTOCOLS,
  type FailClosedRateLimiter,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpAuthStorePort,
} from './types';

export interface McpServerOptions<TContext> {
  serverName: string;
  serverVersion: string;
  issuerUrl: string;
  authStore: McpAuthStorePort;
  rateLimiter: FailClosedRateLimiter;
  resolveDomainContext: (userId: string) => Promise<{ registry: ActionRegistry<TContext>; ctx: TContext }>;
  defaultTokenTtlSec?: number;
  writeRateLimitPerMin?: number;
  authRateLimitPerMin?: number;
}

export interface IssueCodeRequest {
  userId: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  scopes: string[];
  allowDirectWrite?: boolean;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  nowMs?: number;
}

export interface ExchangeCodeRequest {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  deviceLabel?: string;
  privacyMode?: SyncPrivacyMode;
  nowMs?: number;
}

export interface ExchangeCodeResult {
  ok: true;
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  scope: string;
  connectionId: string;
  grantId: string;
}

export interface ExchangeCodeError {
  ok: false;
  status: number;
  error: string;
  errorDescription: string;
}

export class PortableMcpServer<TContext> {
  private readonly defaultTokenTtlSec: number;
  private readonly writeRateLimitPerMin: number;
  private readonly authRateLimitPerMin: number;

  constructor(private readonly opts: McpServerOptions<TContext>) {
    this.defaultTokenTtlSec = opts.defaultTokenTtlSec ?? 30 * 86_400; // 30 days max TTL
    this.writeRateLimitPerMin = opts.writeRateLimitPerMin ?? 30;
    this.authRateLimitPerMin = opts.authRateLimitPerMin ?? 15;
  }

  getOAuthMetadata() {
    const base = this.opts.issuerUrl.replace(/\/+$/, '');
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    };
  }

  getProtectedResourceMetadata() {
    const base = this.opts.issuerUrl.replace(/\/+$/, '');
    return {
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ['header'],
    };
  }

  private async checkRateLimitFailClosed(
    bucket: string,
    limit: number,
    windowSec: number,
    nowMs: number,
  ): Promise<{ allowed: boolean; status: number; message?: string }> {
    try {
      const res = await this.opts.rateLimiter.check(bucket, limit, windowSec, nowMs);
      if (!res.allowed) {
        return {
          allowed: false,
          status: 429,
          message: `Rate limit exceeded. Retry in ${res.retryAfterSec ?? 60}s.`,
        };
      }
      return { allowed: true, status: 200 };
    } catch {
      // Fail-closed security invariant: never allow auth/writes if limiter fails
      return {
        allowed: false,
        status: 503,
        message: 'Rate limiter unavailable (fail-closed protection active).',
      };
    }
  }

  async issueAuthorizationCode(
    req: IssueCodeRequest,
  ): Promise<{ ok: true; code: string; expiresIn: number } | ExchangeCodeError> {
    const nowMs = req.nowMs ?? Date.now();
    const rl = await this.checkRateLimitFailClosed(
      `oauth:code:${req.userId}`,
      this.authRateLimitPerMin,
      60,
      nowMs,
    );
    if (!rl.allowed) {
      return { ok: false, status: rl.status, error: 'rate_limit_exceeded', errorDescription: rl.message ?? 'Rate limited' };
    }

    if (req.codeChallengeMethod !== 'S256' || !req.codeChallenge || req.codeChallenge.length < 32) {
      return {
        ok: false,
        status: 400,
        error: 'invalid_request',
        errorDescription: 'OAuth 2.1 requires PKCE with code_challenge_method=S256.',
      };
    }

    const code = randomToken(32);
    const codeHash = await sha256Hex(code);
    await this.opts.authStore.saveAuthCode({
      codeHash,
      userId: req.userId,
      clientId: req.clientId,
      clientName: req.clientName,
      redirectUri: req.redirectUri,
      scopes: [...req.scopes],
      allowDirectWrite: Boolean(req.allowDirectWrite),
      codeChallenge: req.codeChallenge,
      codeChallengeMethod: 'S256',
      expiresAt: nowMs + 5 * 60_000, // 5 min code TTL
    });

    return { ok: true, code, expiresIn: 300 };
  }

  async exchangeAuthorizationCode(
    req: ExchangeCodeRequest,
  ): Promise<ExchangeCodeResult | ExchangeCodeError> {
    const nowMs = req.nowMs ?? Date.now();
    const rl = await this.checkRateLimitFailClosed(
      `oauth:token:${req.clientId}`,
      this.authRateLimitPerMin,
      60,
      nowMs,
    );
    if (!rl.allowed) {
      return { ok: false, status: rl.status, error: 'rate_limit_exceeded', errorDescription: rl.message ?? 'Rate limited' };
    }

    const codeHash = await sha256Hex(req.code);
    const stored = await this.opts.authStore.consumeAuthCode(codeHash, nowMs);
    if (!stored) {
      return { ok: false, status: 400, error: 'invalid_grant', errorDescription: 'Authorization code is invalid, expired, or already used.' };
    }

    if (stored.clientId !== req.clientId || stored.redirectUri !== req.redirectUri) {
      return { ok: false, status: 400, error: 'invalid_grant', errorDescription: 'Client ID or redirect_uri mismatch.' };
    }

    const pkceOk = await verifyPkceS256(req.codeVerifier, stored.codeChallenge);
    if (!pkceOk) {
      return { ok: false, status: 400, error: 'invalid_grant', errorDescription: 'PKCE S256 verification failed.' };
    }

    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + this.defaultTokenTtlSec * 1000).toISOString();

    const grant: McpGrant = {
      id: newId('grt'),
      userId: stored.userId,
      clientId: stored.clientId,
      clientName: stored.clientName,
      scopes: [...stored.scopes],
      allowDirectWrite: stored.allowDirectWrite,
      privacyMode: req.privacyMode ?? 'scoped-mcp-cloud',
      createdAt: nowIso,
      revokedAt: null,
    };
    await this.opts.authStore.createGrant(grant);

    const accessToken = `swal_mcp_${randomToken(36)}`;
    const tokenHash = await sha256Hex(accessToken);
    const conn: McpConnection = {
      id: newId('conn'),
      grantId: grant.id,
      userId: stored.userId,
      clientId: stored.clientId,
      clientName: stored.clientName,
      deviceLabel: req.deviceLabel ?? stored.clientName,
      tokenHash,
      scopes: [...stored.scopes],
      allowDirectWrite: stored.allowDirectWrite,
      createdAt: nowIso,
      expiresAt: expiresAtIso,
      lastUsedAt: null,
      revokedAt: null,
    };
    await this.opts.authStore.createConnection(conn);

    return {
      ok: true,
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.defaultTokenTtlSec,
      scope: conn.scopes.join(' '),
      connectionId: conn.id,
      grantId: grant.id,
    };
  }

  /**
   * Handles a single Streamable HTTP MCP JSON-RPC request authenticated by Bearer token.
   */
  async handleRpc(
    bearerToken: string | null,
    rpc: JsonRpcRequest,
    nowMs = Date.now(),
  ): Promise<{ httpStatus: number; body: JsonRpcResponse }> {
    const reqId = rpc?.id ?? null;

    if (!bearerToken) {
      return {
        httpStatus: 401,
        body: { jsonrpc: '2.0', id: reqId, error: { code: -32001, message: 'Missing Bearer access token.' } },
      };
    }

    const tokenHash = await sha256Hex(bearerToken);
    const conn = await this.opts.authStore.findConnectionByTokenHash(tokenHash);
    if (!conn || conn.revokedAt) {
      return {
        httpStatus: 401,
        body: { jsonrpc: '2.0', id: reqId, error: { code: -32001, message: 'Invalid or revoked MCP connection.' } },
      };
    }

    if (Date.parse(conn.expiresAt) <= nowMs) {
      return {
        httpStatus: 401,
        body: { jsonrpc: '2.0', id: reqId, error: { code: -32001, message: 'MCP connection token expired.' } },
      };
    }

    const grant = await this.opts.authStore.getGrant(conn.grantId);
    if (!grant || grant.revokedAt) {
      return {
        httpStatus: 401,
        body: { jsonrpc: '2.0', id: reqId, error: { code: -32001, message: 'Underlying OAuth grant was revoked.' } },
      };
    }

    const masterOn = await this.opts.authStore.isMasterEnabled(conn.userId);
    if (!masterOn) {
      return {
        httpStatus: 403,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32003, message: 'MCP access is currently paused by the user master kill switch.' },
        },
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    await this.opts.authStore.touchConnection(conn.id, nowIso);

    if (rpc.method === 'initialize') {
      const requestedVersion =
        isPlainObject(rpc.params) && typeof rpc.params.protocolVersion === 'string'
          ? rpc.params.protocolVersion
          : SUPPORTED_MCP_PROTOCOLS[0];
      const protocolVersion = (SUPPORTED_MCP_PROTOCOLS as readonly string[]).includes(requestedVersion)
        ? requestedVersion
        : SUPPORTED_MCP_PROTOCOLS[0];

      return {
        httpStatus: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: this.opts.serverName,
              version: this.opts.serverVersion,
            },
          },
        },
      };
    }

    if (rpc.method === 'ping') {
      return { httpStatus: 200, body: { jsonrpc: '2.0', id: reqId, result: {} } };
    }

    const { registry, ctx } = await this.opts.resolveDomainContext(conn.userId);

    if (rpc.method === 'tools/list') {
      // Only advertise tools that this connection has scopes for (or public tools)
      const connScopes = new Set(conn.scopes);
      const descriptors = registry.list().filter((d) =>
        d.requiredScopes.length === 0 || d.requiredScopes.every((s) => connScopes.has(s)),
      );
      return {
        httpStatus: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            tools: descriptors.map((d) => ({
              name: d.mcpName,
              description: d.description,
              inputSchema: d.inputSchema,
            })),
          },
        },
      };
    }

    if (rpc.method === 'tools/call') {
      const params = isPlainObject(rpc.params) ? rpc.params : {};
      const toolName = typeof params.name === 'string' ? params.name : '';
      const args = params.arguments ?? {};

      const action = registry.getByMcpName(toolName);
      if (!action) {
        return {
          httpStatus: 404,
          body: { jsonrpc: '2.0', id: reqId, error: { code: -32601, message: `Unknown MCP tool "${toolName}".` } },
        };
      }

      const connScopes = new Set(conn.scopes);
      const missingScopes = action.requiredScopes.filter((s) => !connScopes.has(s));
      if (missingScopes.length > 0) {
        await this.opts.authStore.appendAudit({
          id: newId('maud'),
          userId: conn.userId,
          connectionId: conn.id,
          clientName: conn.clientName,
          toolName,
          scopeUsed: null,
          risk: action.risk,
          status: 'denied',
          entityIds: [],
          timestamp: nowIso,
          note: `Missing scopes: ${missingScopes.join(', ')}`,
        });
        return {
          httpStatus: 403,
          body: {
            jsonrpc: '2.0',
            id: reqId,
            error: { code: -32003, message: `Insufficient scope. Required: ${missingScopes.join(', ')}` },
          },
        };
      }

      // Fail-closed rate limiting on mutating calls
      if (action.risk !== 'read') {
        const rl = await this.checkRateLimitFailClosed(
          `mcp:write:${conn.userId}:${conn.id}`,
          this.writeRateLimitPerMin,
          60,
          nowMs,
        );
        if (!rl.allowed) {
          return {
            httpStatus: rl.status,
            body: {
              jsonrpc: '2.0',
              id: reqId,
              error: { code: -32029, message: rl.message ?? 'Rate limit exceeded.' },
            },
          };
        }
      }

      const executionMode =
        action.risk === 'read'
          ? 'direct'
          : action.risk === 'write' && conn.allowDirectWrite
            ? 'direct'
            : 'propose';

      const idempotencyKey =
        isPlainObject(args) && typeof args.idempotencyKey === 'string'
          ? args.idempotencyKey
          : undefined;

      // Strip idempotencyKey before passing to strict action schema if not declared
      let cleanArgs = args;
      if (idempotencyKey && isPlainObject(args) && !action.inputSchema.properties?.idempotencyKey) {
        const { idempotencyKey: _drop, ...rest } = args;
        cleanArgs = rest;
      }

      const invoked = await registry.invoke(action.id, cleanArgs, ctx, {
        origin: 'mcp',
        actor: `mcp:${conn.clientName}:${conn.id}`,
        mode: executionMode,
        idempotencyKey,
        now: nowIso,
      });

      if (invoked.status === 'invalid') {
        await this.opts.authStore.appendAudit({
          id: newId('maud'),
          userId: conn.userId,
          connectionId: conn.id,
          clientName: conn.clientName,
          toolName,
          scopeUsed: action.requiredScopes[0] ?? null,
          risk: action.risk,
          status: 'error',
          entityIds: [],
          timestamp: nowIso,
          note: `Validation failed (${invoked.issues.length} issues)`,
        });
        return {
          httpStatus: 200,
          body: {
            jsonrpc: '2.0',
            id: reqId,
            result: {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ error: 'VALIDATION_FAILED', issues: invoked.issues }) }],
            },
          },
        };
      }

      if (invoked.status === 'error') {
        return {
          httpStatus: 200,
          body: {
            jsonrpc: '2.0',
            id: reqId,
            result: {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ error: invoked.code, message: invoked.message }) }],
            },
          },
        };
      }

      const payload =
        invoked.status === 'proposed'
          ? {
              status: 'proposed',
              proposalId: invoked.proposal.id,
              diff: invoked.proposal.diff,
              message: 'Proposal queued for user approval in app UI.',
            }
          : {
              status: 'ok',
              output: invoked.output,
              receiptId: invoked.receipt?.id ?? null,
            };

      await this.opts.authStore.appendAudit({
        id: newId('maud'),
        userId: conn.userId,
        connectionId: conn.id,
        clientName: conn.clientName,
        toolName,
        scopeUsed: action.requiredScopes[0] ?? null,
        risk: action.risk,
        status: invoked.status === 'proposed' ? 'proposed' : 'ok',
        entityIds: invoked.audit.entityIds,
        timestamp: nowIso,
        note: invoked.audit.note,
      });

      return {
        httpStatus: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            isError: false,
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          },
        },
      };
    }

    return {
      httpStatus: 400,
      body: { jsonrpc: '2.0', id: reqId, error: { code: -32601, message: `Unsupported MCP method "${rpc.method}".` } },
    };
  }
}
