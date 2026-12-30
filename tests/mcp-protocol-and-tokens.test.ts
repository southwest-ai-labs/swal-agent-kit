import { describe, expect, it } from 'vitest';
import { ActionRegistry } from '../src/registry';
import { MemoryAgentStorage } from '../src/proposals';
import {
  buildDiscoverResult,
  createEphemeralPersonalMcpSession,
  D1PersonalTokenStore,
  describeMcpTools,
  deserializeAllowedIps,
  extractClientIp,
  getRequiredScopesForTool,
  isIpAllowed,
  isPersonalMcpToken,
  MCP_LEGACY_VERSIONS,
  MCP_MODERN_VERSION,
  MCP_RPC_ERROR,
  normalizeIp,
  normalizePersonalTokenScope,
  originAllowed,
  parseAllowedIpsInput,
  readEra,
  readRpc,
  toModernMcpResult,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
} from '../src/mcp';

interface StoredTokenRow {
  id: string;
  token_hash: string;
  workspace_id: string;
  user_id: string;
  name: string;
  scope: string;
  allowed_ips: string | null;
  created_at: string;
  expires_at: string;
  last_used_on: string | null;
  revoked_at: string | null;
}

function createInMemoryTokenDb(): D1DatabaseLike {
  const rows: StoredTokenRow[] = [];

  return {
    prepare(query: string): D1PreparedStatementLike {
      let args: unknown[] = [];
      const stmt: D1PreparedStatementLike = {
        bind(...values: unknown[]) {
          args = values;
          return stmt;
        },
        async first<T>() {
          if (query.includes('WHERE token_hash = ?')) {
            const [hash, nowIso] = args as [string, string];
            const found = rows.find(
              (r) => r.token_hash === hash && r.revoked_at === null && r.expires_at > nowIso,
            );
            if (!found) return null;
            return {
              id: found.id,
              name: found.name,
              scope: found.scope,
              allowedIpsRaw: found.allowed_ips,
              userId: found.user_id,
              workspaceId: found.workspace_id,
              lastUsedOn: found.last_used_on,
            } as T;
          }
          return null;
        },
        async all<T>() {
          if (query.includes('FROM mcp_tokens')) {
            const [ws, user, nowIso] = args as [string, string, string];
            const filtered = rows
              .filter(
                (r) =>
                  r.workspace_id === ws &&
                  r.user_id === user &&
                  r.revoked_at === null &&
                  r.expires_at > nowIso,
              )
              .map((r) => ({
                id: r.id,
                name: r.name,
                scope: r.scope,
                allowedIpsRaw: r.allowed_ips,
                createdAt: r.created_at,
                expiresAt: r.expires_at,
                lastUsedOn: r.last_used_on,
              }));
            return { results: filtered as T[] };
          }
          return { results: [] };
        },
        async run() {
          if (query.includes('INSERT INTO mcp_tokens')) {
            const [
              id,
              hash,
              ws,
              user,
              name,
              scope,
              allowedIps,
              createdAt,
              expiresAt,
              _ws2,
              _u2,
              nowIso,
              max,
            ] = args as [
              string,
              string,
              string,
              string,
              string,
              string,
              string | null,
              string,
              string,
              string,
              string,
              string,
              number,
            ];
            const active = rows.filter(
              (r) =>
                r.workspace_id === ws &&
                r.user_id === user &&
                r.revoked_at === null &&
                r.expires_at > nowIso,
            ).length;
            if (active >= max) return { success: true, meta: { changes: 0 } };
            rows.push({
              id,
              token_hash: hash,
              workspace_id: ws,
              user_id: user,
              name,
              scope,
              allowed_ips: allowedIps,
              created_at: createdAt,
              expires_at: expiresAt,
              last_used_on: null,
              revoked_at: null,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (query.includes('SET revoked_at = ?')) {
            const [revokedAt, id, ws, user] = args as [string, string, string, string];
            const found = rows.find(
              (r) =>
                r.id === id &&
                r.workspace_id === ws &&
                r.user_id === user &&
                r.revoked_at === null,
            );
            if (!found) return { success: true, meta: { changes: 0 } };
            found.revoked_at = revokedAt;
            return { success: true, meta: { changes: 1 } };
          }
          if (query.includes('SET last_used_on = ?')) {
            const [today, id] = args as [string, string];
            const found = rows.find((r) => r.id === id);
            if (found) found.last_used_on = today;
            return { success: true, meta: { changes: found ? 1 : 0 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  };
}

describe('@swal/agent-kit/mcp — protocol 2026-07-28 negotiation', () => {
  it('routes legacy initialize requests without modern headers', () => {
    const rpc = readRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(rpc).not.toBeNull();
    expect(readEra(new Headers(), rpc!)).toEqual({ era: 'legacy' });
  });

  it('validates modern 2026-07-28 headers and body parity', () => {
    const rpc = readRpc({
      jsonrpc: '2.0',
      id: 'req-1',
      method: 'tools/call',
      params: {
        name: 'shelf_inventory_list',
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MCP_MODERN_VERSION,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    });
    expect(rpc).not.toBeNull();

    const okHeaders = new Headers({
      'mcp-protocol-version': MCP_MODERN_VERSION,
      'mcp-method': 'tools/call',
      'mcp-name': 'shelf_inventory_list',
    });
    expect(readEra(okHeaders, rpc!)).toEqual({ era: 'modern' });

    const mismatchHeaders = new Headers({
      'mcp-protocol-version': MCP_MODERN_VERSION,
      'mcp-method': 'tools/call',
      'mcp-name': 'other_tool',
    });
    const mismatch = readEra(mismatchHeaders, rpc!);
    expect(mismatch.era).toBe('error');
    if (mismatch.era === 'error') {
      expect(mismatch.code).toBe(MCP_RPC_ERROR.headerMismatch);
    }
  });

  it('builds discover payload, deterministic tool annotations, modern wrappers, and checks Origin', () => {
    const discover = buildDiscoverResult({
      server: { name: 'shelf-mcp', version: '1.1.0' },
      instructions: 'Shelf inventory MCP.',
    });
    expect(discover.supportedVersions).toEqual([MCP_MODERN_VERSION, ...MCP_LEGACY_VERSIONS]);
    expect(discover.resultType).toBe('complete');

    const catalog = [
      {
        mcpName: 'shelf_plan_propose',
        title: 'Proponer plan',
        risk: 'propose' as const,
        requiredScopes: ['shelf:inventory:propose'],
      },
      {
        mcpName: 'shelf_inventory_list',
        title: 'Listar inventario',
        risk: 'read' as const,
        requiredScopes: ['shelf:inventory:read'],
      },
    ];
    const described = describeMcpTools(
      [{ name: 'shelf_plan_propose' }, { name: 'shelf_inventory_list' }],
      catalog,
    );
    expect(described.map((t) => t.name)).toEqual(['shelf_inventory_list', 'shelf_plan_propose']);
    expect(described[0]?.annotations.readOnlyHint).toBe(true);
    expect(described[1]?.annotations.readOnlyHint).toBe(false);
    expect(getRequiredScopesForTool('shelf_inventory_list', catalog)).toEqual([
      'shelf:inventory:read',
    ]);

    const wrappedList = toModernMcpResult('tools/list', { tools: described });
    expect(wrappedList.resultType).toBe('complete');
    expect(wrappedList.cacheScope).toBe('private');

    expect(originAllowed(new Request('http://localhost:4321/api/mcp'))).toBe(true);
    expect(
      originAllowed(
        new Request('http://localhost:4321/api/mcp', {
          headers: { origin: 'http://localhost:9999' },
        }),
      ),
    ).toBe(false);
  });
});

describe('@swal/agent-kit/mcp — D1PersonalTokenStore & ephemeral MCP session', () => {
  it('creates, lists, verifies, caps, and revokes prefixed personal tokens', async () => {
    expect(normalizePersonalTokenScope('leer')).toBe('read');
    expect(normalizePersonalTokenScope('proponer')).toBe('propose');
    expect(isPersonalMcpToken('shlf_abc', 'shlf_')).toBe(true);
    expect(isPersonalMcpToken('scom_abc', 'shlf_')).toBe(false);

    const db = createInMemoryTokenDb();
    const store = new D1PersonalTokenStore(db, { prefix: 'shlf_', maxTokens: 2 });
    const now = Date.parse('2026-12-28T23:00:00.000Z');

    const created = await store.create({
      workspaceId: 'ws-prod',
      userId: 'user-1',
      name: 'Claude en portátil',
      scope: 'proponer',
      days: 30,
      nowMs: now,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.token.startsWith('shlf_')).toBe(true);

    const verified = await store.verify(created.token, now + 1000);
    expect(verified).toMatchObject({
      id: created.view.id,
      userId: 'user-1',
      workspaceId: 'ws-prod',
      scope: 'propose',
    });

    const second = await store.create({
      workspaceId: 'ws-prod',
      userId: 'user-1',
      name: 'Codex CLI',
      scope: 'read',
      days: 7,
      nowMs: now,
    });
    expect(second.ok).toBe(true);

    const capped = await store.create({
      workspaceId: 'ws-prod',
      userId: 'user-1',
      name: 'Tercera clave',
      scope: 'read',
      days: 7,
      nowMs: now,
    });
    expect(capped.ok).toBe(false);
    if (!capped.ok) expect(capped.code).toBe('TOO_MANY');

    const active = await store.listActive('ws-prod', 'user-1', now);
    expect(active).toHaveLength(2);

    const revoked = await store.revoke('ws-prod', 'user-1', created.view.id, now + 2000);
    expect(revoked.ok).toBe(true);
    expect(await store.verify(created.token, now + 3000)).toBeNull();
  });

  it('executes a scoped tool through createEphemeralPersonalMcpSession', async () => {
    const registry = new ActionRegistry<{ bodega: string }>('shelf', new MemoryAgentStorage());
    registry.register<Record<string, never>, { bodega: string }>({
      id: 'shelf.inventory.ping',
      mcpName: 'shelf_inventory_ping',
      version: '1.0.0',
      title: 'Ping inventario',
      description: 'Verifica la bodega activa.',
      risk: 'read',
      requiredScopes: ['shelf:inventory:read'],
      reversible: false,
      requiresHumanApprovalByDefault: false,
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
      validate: () => ({ ok: true, value: {} }),
      async execute(_input, ctx) {
        return { output: { bodega: ctx.bodega }, entityIds: [ctx.bodega], summary: 'ok' };
      },
    });

    const session = await createEphemeralPersonalMcpSession({
      serverName: 'shelf-mcp',
      serverVersion: '1.1.0',
      issuer: 'http://localhost:4321/local',
      resourceUrl: 'http://localhost:4321/mcp',
      scopesSupported: ['shelf:inventory:read', 'shelf:inventory:propose'],
      grantedScopes: ['shelf:inventory:read'],
      userId: 'user-1',
      tokenId: 'mct_1',
      clientName: 'Claude en portátil',
      resolveDomainContext: async () => ({ registry, ctx: { bodega: 'productora-cali' } }),
    });

    const res = await session.server.handleRpc(session.bearer, {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name: 'shelf_inventory_ping', arguments: {} },
    });
    expect(res.httpStatus).toBe(200);
    expect(JSON.stringify(res.body)).toContain('productora-cali');
  });

  it('pins tokens to creator IP by default, supports multi-IP & wildcard, and fails closed on mismatch', async () => {
    expect(normalizeIp('::ffff:190.24.10.5')).toBe('190.24.10.5');
    expect(normalizeIp('190.24.10.5:44321')).toBe('190.24.10.5');
    expect(normalizeIp('[2001:db8::1]')).toBe('2001:db8::1');
    expect(normalizeIp('not-an-ip')).toBeNull();

    expect(
      extractClientIp(
        new Request('https://app.swal.network/api/mcp', {
          headers: {
            'cf-connecting-ip': '198.51.100.7',
            'x-forwarded-for': '203.0.113.9, 10.0.0.1',
          },
        }),
      ),
    ).toBe('198.51.100.7');
    expect(
      extractClientIp(
        new Request('https://app.swal.network/api/mcp', {
          headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' },
        }),
      ),
    ).toBe('203.0.113.9');
    expect(
      extractClientIp(
        new Request('https://app.swal.network/api/mcp', {
          headers: { 'x-real-ip': '2001:db8::2' },
        }),
      ),
    ).toBe('2001:db8::2');

    expect(parseAllowedIpsInput('*')).toEqual({ ok: true, ips: [] });
    expect(parseAllowedIpsInput('198.51.100.7, ::ffff:198.51.100.7; 2001:db8::1')).toEqual({
      ok: true,
      ips: ['198.51.100.7', '2001:db8::1'],
    });
    expect(parseAllowedIpsInput('999.0.0.1').ok).toBe(false);
    expect(deserializeAllowedIps('198.51.100.7,2001:db8::1')).toEqual([
      '198.51.100.7',
      '2001:db8::1',
    ]);
    expect(isIpAllowed(null, [])).toBe(true);
    expect(isIpAllowed(null, ['198.51.100.7'])).toBe(false);

    const db = createInMemoryTokenDb();
    const store = new D1PersonalTokenStore(db, { prefix: 'shlf_', maxTokens: 5 });
    const now = Date.parse('2026-12-29T18:00:00.000Z');

    // Default pins to creatorIp when allowedIps is omitted
    const pinned = await store.create({
      workspaceId: 'ws-1',
      userId: 'u-1',
      name: 'Pinned token',
      scope: 'propose',
      days: 30,
      creatorIp: '::ffff:198.51.100.7',
      nowMs: now,
    });
    expect(pinned.ok).toBe(true);
    if (!pinned.ok) return;
    expect(pinned.view.allowedIps).toEqual(['198.51.100.7']);

    // Fails closed when callerIp is missing or different
    expect(await store.verify(pinned.token, now + 1000)).toBeNull();
    expect(await store.verify(pinned.token, now + 1000, '203.0.113.55')).toBeNull();
    // Succeeds when callerIp matches (even IPv4-mapped)
    const okPinned = await store.verify(pinned.token, now + 1000, '::ffff:198.51.100.7');
    expect(okPinned?.allowedIps).toEqual(['198.51.100.7']);

    // Explicit wildcard allows any IP
    const wildcard = await store.create({
      workspaceId: 'ws-1',
      userId: 'u-1',
      name: 'Any IP token',
      scope: 'read',
      days: 7,
      allowedIps: '*',
      creatorIp: '198.51.100.7',
      nowMs: now,
    });
    expect(wildcard.ok).toBe(true);
    if (!wildcard.ok) return;
    expect(wildcard.view.allowedIps).toEqual([]);
    expect(await store.verify(wildcard.token, now + 1000, '203.0.113.99')).not.toBeNull();
    expect(await store.verify(wildcard.token, now + 1000, null)).not.toBeNull();

    // Invalid IP returns 400
    const bad = await store.create({
      workspaceId: 'ws-1',
      userId: 'u-1',
      name: 'Bad IP',
      scope: 'read',
      days: 7,
      allowedIps: 'not-valid',
      nowMs: now,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.status).toBe(400);

    const active = await store.listActive('ws-1', 'u-1', now);
    expect(active.find((t) => t.id === pinned.view.id)?.allowedIps).toEqual(['198.51.100.7']);
  });
});
