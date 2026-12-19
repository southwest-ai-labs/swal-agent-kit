import { describe, expect, it } from 'vitest';
import {
  ActionRegistry,
  FederatedMcpResourceServer,
  MemoryAgentStorage,
  MemoryRateLimiter,
  generateSwalSigningKeyPair,
  importSwalPublicJwk,
  signFederatedSwalToken,
  type FailClosedRateLimiter,
} from '../src/index';

interface AppCtx {
  appName: string;
  userId: string;
}

function makeSimpleRegistry(appId: string, scopePrefix: string) {
  const reg = new ActionRegistry<AppCtx>(appId, new MemoryAgentStorage());
  reg.register<Record<string, never>, { app: string; user: string }>({
    id: `${appId}.status.get`,
    mcpName: `${appId}_status_get`,
    version: '1.0.0',
    title: 'Get status',
    description: 'Reads app status for the authenticated SWAL user.',
    risk: 'read',
    requiredScopes: [`${scopePrefix}:read`],
    reversible: false,
    requiresHumanApprovalByDefault: false,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    validate: () => ({ ok: true, value: {} }),
    execute(_input, ctx) {
      return { output: { app: ctx.appName, user: ctx.userId }, entityIds: [ctx.userId], summary: 'ok' };
    },
  });
  return reg;
}

describe('ADR-007: Unified SWAL Identity + Federated Per-App MCP Resource Servers', () => {
  it('allows ONE SWAL user across multiple apps while strictly blocking cross-app token replay (AUDIENCE_MISMATCH)', async () => {
    const idpUrl = 'https://id.swal.network';
    const appAResource = 'https://mcp.app-a.swal.network/mcp';
    const appBResource = 'https://mcp.app-b.swal.network/mcp';

    const { privateKey, publicJwk } = await generateSwalSigningKeyPair();
    const verifyKey = await importSwalPublicJwk(publicJwk);
    const revokedJtis = new Set<string>();

    const serverA = new FederatedMcpResourceServer<AppCtx>({
      serverName: 'app-a-mcp',
      serverVersion: '1.0.0',
      authorizationServerUrl: idpUrl,
      resourceUrl: appAResource,
      verifyKey,
      scopesSupported: ['appa:read'],
      rateLimiter: new MemoryRateLimiter(),
      isRevoked: (c) => revokedJtis.has(c.jti),
      resolveDomainContext: async (claims) => ({
        registry: makeSimpleRegistry('appa', 'appa'),
        ctx: { appName: 'App A', userId: claims.sub },
      }),
    });

    const serverB = new FederatedMcpResourceServer<AppCtx>({
      serverName: 'app-b-mcp',
      serverVersion: '1.0.0',
      authorizationServerUrl: idpUrl,
      resourceUrl: appBResource,
      verifyKey,
      scopesSupported: ['appb:read'],
      rateLimiter: new MemoryRateLimiter(),
      resolveDomainContext: async (claims) => ({
        registry: makeSimpleRegistry('appb', 'appb'),
        ctx: { appName: 'App B', userId: claims.sub },
      }),
    });

    expect(serverA.getProtectedResourceMetadata().authorization_servers).toEqual([idpUrl]);
    expect(serverB.getProtectedResourceMetadata().authorization_servers).toEqual([idpUrl]);

    const nowSec = Math.floor(Date.now() / 1000);
    const tokenForAppA = await signFederatedSwalToken(
      {
        iss: idpUrl,
        sub: 'swal_user_001',
        aud: appAResource,
        scope: 'appa:read',
        jti: 'conn-001',
        client_name: 'Gemini',
        iat: nowSec,
        exp: nowSec + 900,
      },
      privateKey,
      'ES256',
    );

    const okA = await serverA.handleRpc(tokenForAppA, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'appa_status_get', arguments: {} },
    });
    expect(okA.httpStatus).toBe(200);
    expect(JSON.stringify(okA.body.result)).toContain('swal_user_001');

    const replayB = await serverB.handleRpc(tokenForAppA, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    expect(replayB.httpStatus).toBe(401);
    expect(replayB.body.error?.message).toContain('AUDIENCE_MISMATCH');

    revokedJtis.add('conn-001');
    const afterRevoke = await serverA.handleRpc(tokenForAppA, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
    });
    expect(afterRevoke.httpStatus).toBe(401);
    expect(afterRevoke.body.error?.message).toContain('REVOKED');
  });

  it('fails closed (503) on mutating tool call if D1RateLimiter throws', async () => {
    const idpUrl = 'https://id.swal.network';
    const resourceUrl = 'https://mcp.demo.swal.network/mcp';
    const { privateKey, publicJwk } = await generateSwalSigningKeyPair();
    const verifyKey = await importSwalPublicJwk(publicJwk);

    const reg = new ActionRegistry<AppCtx>('demo', new MemoryAgentStorage());
    reg.register<Record<string, never>, { ok: boolean }>({
      id: 'demo.write.op',
      mcpName: 'demo_write_op',
      version: '1.0.0',
      title: 'Write',
      description: 'Write op',
      risk: 'propose',
      requiredScopes: ['demo:write'],
      reversible: false,
      requiresHumanApprovalByDefault: true,
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
      validate: () => ({ ok: true, value: {} }),
      execute: () => ({ output: { ok: true }, entityIds: [], summary: 'ok' }),
    });

    const brokenLimiter: FailClosedRateLimiter = {
      async check() {
        throw new Error('D1 unavailable');
      },
    };

    const srv = new FederatedMcpResourceServer<AppCtx>({
      serverName: 'demo-mcp',
      serverVersion: '1.0.0',
      authorizationServerUrl: idpUrl,
      resourceUrl,
      verifyKey,
      scopesSupported: ['demo:write'],
      rateLimiter: brokenLimiter,
      resolveDomainContext: async () => ({ registry: reg, ctx: { appName: 'Demo', userId: 'u1' } }),
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const tok = await signFederatedSwalToken(
      {
        iss: idpUrl,
        sub: 'swal_u1',
        aud: resourceUrl,
        scope: 'demo:write',
        jti: 'c1',
        client_name: 'Claude',
        iat: nowSec,
        exp: nowSec + 600,
      },
      privateKey,
      'ES256',
    );

    const res = await srv.handleRpc(tok, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'demo_write_op', arguments: {} },
    });
    expect(res.httpStatus).toBe(503);
  });
});
