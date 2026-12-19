// @swal/agent-kit/mcp — Federated MCP Resource Server backed by Central SWAL Identity (ADR-007)
// Per-app MCP workers hold ZERO user/passkey tables; they verify SWAL-issued audience-bound tokens.
import {
  verifyFederatedSwalToken,
  type FederatedSwalClaims,
} from '../auth/federated-token';
import type { ActionRegistry } from '../registry';
import { isPlainObject, newId } from '../safety';
import {
  SUPPORTED_MCP_PROTOCOLS,
  type FailClosedRateLimiter,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpAuditRecord,
} from './types';

export interface ResourceAuditSink {
  appendAudit(record: McpAuditRecord): Promise<void>;
}

export interface FederatedResourceServerOptions<TContext> {
  serverName: string;
  serverVersion: string;
  /** Canonical Central SWAL Authorization Server (e.g. https://id.swal.network) */
  authorizationServerUrl: string;
  /** Canonical MCP Resource URL for THIS app (e.g. https://mcp.app.swal.network/mcp) */
  resourceUrl: string;
  /** Public key (ES256) or shared HMAC key (HS256) used to verify Central SWAL IdP tokens */
  verifyKey: CryptoKey;
  alg?: 'ES256' | 'HS256';
  /** Scopes advertised in /.well-known/oauth-protected-resource */
  scopesSupported: readonly string[];
  rateLimiter: FailClosedRateLimiter;
  auditSink?: ResourceAuditSink;
  /** Optional check against Central SWAL IdP revocation list / global kill switch */
  isRevoked?: (claims: FederatedSwalClaims) => Promise<boolean> | boolean;
  resolveDomainContext: (
    claims: FederatedSwalClaims,
  ) => Promise<{ registry: ActionRegistry<TContext>; ctx: TContext }>;
  writeRateLimitPerMin?: number;
}

export class FederatedMcpResourceServer<TContext> {
  private readonly writeRateLimitPerMin: number;

  constructor(private readonly opts: FederatedResourceServerOptions<TContext>) {
    this.writeRateLimitPerMin = opts.writeRateLimitPerMin ?? 30;
  }

  /** RFC 9728 Protected Resource Metadata pointing MCP clients directly to Central SWAL IdP */
  getProtectedResourceMetadata() {
    const authServer = this.opts.authorizationServerUrl.replace(/\/+$/, '');
    return {
      resource: this.opts.resourceUrl,
      authorization_servers: [authServer],
      bearer_methods_supported: ['header'],
      scopes_supported: [...this.opts.scopesSupported],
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
      return {
        allowed: false,
        status: 503,
        message: 'Rate limiter unavailable (fail-closed protection active).',
      };
    }
  }

  async handleRpc(
    bearerToken: string | null,
    rpc: JsonRpcRequest,
    nowMs = Date.now(),
  ): Promise<{ httpStatus: number; body: JsonRpcResponse; wwwAuthenticate?: string }> {
    const reqId = rpc?.id ?? null;
    const metaHint = `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource', this.opts.resourceUrl).href}"`;

    if (!bearerToken) {
      return {
        httpStatus: 401,
        wwwAuthenticate: metaHint,
        body: { jsonrpc: '2.0', id: reqId, error: { code: -32001, message: 'Missing SWAL Bearer token.' } },
      };
    }

    const verified = await verifyFederatedSwalToken(bearerToken, {
      expectedIssuer: this.opts.authorizationServerUrl,
      expectedAudience: this.opts.resourceUrl,
      verifyKey: this.opts.verifyKey,
      alg: this.opts.alg ?? 'ES256',
      nowSec: Math.floor(nowMs / 1000),
      isRevoked: this.opts.isRevoked,
    });

    if (!verified.ok) {
      return {
        httpStatus: 401,
        wwwAuthenticate: `${metaHint}, error="invalid_token"`,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32001, message: `${verified.code}: ${verified.message}` },
        },
      };
    }

    const { claims, scopes } = verified;
    const nowIso = new Date(nowMs).toISOString();

    if (rpc.method === 'initialize') {
      const requested =
        isPlainObject(rpc.params) && typeof rpc.params.protocolVersion === 'string'
          ? rpc.params.protocolVersion
          : SUPPORTED_MCP_PROTOCOLS[0];
      const protocolVersion = (SUPPORTED_MCP_PROTOCOLS as readonly string[]).includes(requested)
        ? requested
        : SUPPORTED_MCP_PROTOCOLS[0];
      return {
        httpStatus: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: this.opts.serverName, version: this.opts.serverVersion },
          },
        },
      };
    }

    if (rpc.method === 'ping') {
      return { httpStatus: 200, body: { jsonrpc: '2.0', id: reqId, result: {} } };
    }

    const { registry, ctx } = await this.opts.resolveDomainContext(claims);
    const scopeSet = new Set(scopes);

    if (rpc.method === 'tools/list') {
      const visible = registry
        .list()
        .filter((d) => d.requiredScopes.length === 0 || d.requiredScopes.every((s) => scopeSet.has(s)));
      return {
        httpStatus: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            tools: visible.map((d) => ({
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

      const missingScopes = action.requiredScopes.filter((s) => !scopeSet.has(s));
      if (missingScopes.length > 0) {
        await this.opts.auditSink?.appendAudit({
          id: newId('maud'),
          userId: claims.sub,
          connectionId: claims.jti,
          clientName: claims.client_name,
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

      if (action.risk !== 'read') {
        const rl = await this.checkRateLimitFailClosed(
          `mcp:write:${claims.sub}:${claims.jti}`,
          this.writeRateLimitPerMin,
          60,
          nowMs,
        );
        if (!rl.allowed) {
          return {
            httpStatus: rl.status,
            body: { jsonrpc: '2.0', id: reqId, error: { code: -32029, message: rl.message ?? 'Rate limited.' } },
          };
        }
      }

      const executionMode =
        action.risk === 'read'
          ? 'direct'
          : action.risk === 'write' && claims.allow_direct_write
            ? 'direct'
            : 'propose';

      const idempotencyKey =
        isPlainObject(args) && typeof args.idempotencyKey === 'string'
          ? args.idempotencyKey
          : undefined;

      let cleanArgs = args;
      if (idempotencyKey && isPlainObject(args) && !action.inputSchema.properties?.idempotencyKey) {
        const { idempotencyKey: _drop, ...rest } = args;
        cleanArgs = rest;
      }

      const invoked = await registry.invoke(action.id, cleanArgs, ctx, {
        origin: 'mcp',
        actor: `swal:${claims.sub}:${claims.client_name}`,
        mode: executionMode,
        idempotencyKey,
        now: nowIso,
      });

      if (invoked.status === 'invalid') {
        await this.opts.auditSink?.appendAudit({
          id: newId('maud'),
          userId: claims.sub,
          connectionId: claims.jti,
          clientName: claims.client_name,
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

      await this.opts.auditSink?.appendAudit({
        id: newId('maud'),
        userId: claims.sub,
        connectionId: claims.jti,
        clientName: claims.client_name,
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
