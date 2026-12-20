import { describe, expect, it, vi } from 'vitest';
import {
  createRemoteIntrospectionChecker,
  type FederatedSwalClaims,
} from '../src/index';

const SAMPLE_CLAIMS: FederatedSwalClaims = {
  iss: 'https://id.swal.network',
  sub: 'swal_u_01',
  aud: 'https://mcp.demo.swal.network/mcp',
  scope: 'demo:read',
  jti: 'conn-123',
  client_name: 'Gemini',
  iat: 1000,
  exp: 1900,
};

describe('@swal/agent-kit/mcp createRemoteIntrospectionChecker (fail-closed)', () => {
  it('returns false (not revoked) when IdP responds { active: true } and true when { active: false }', async () => {
    let activeFlag = true;
    const fakeFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe('Bearer secret_key');
      return new Response(JSON.stringify({ active: activeFlag }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const isRevoked = createRemoteIntrospectionChecker({
      idpBaseUrl: 'https://id.swal.network',
      introspectKey: 'secret_key',
      fetchImpl: fakeFetch,
    });

    expect(await isRevoked(SAMPLE_CLAIMS)).toBe(false);
    activeFlag = false;
    expect(await isRevoked(SAMPLE_CLAIMS)).toBe(true);
    expect(fakeFetch).toHaveBeenCalledTimes(2);
  });

  it('fails closed (returns true = revoked) on HTTP 500, network error or missing key', async () => {
    const serverErr = createRemoteIntrospectionChecker({
      idpBaseUrl: 'https://id.swal.network',
      introspectKey: 'k1',
      fetchImpl: async () => new Response('boom', { status: 503 }),
    });
    expect(await serverErr(SAMPLE_CLAIMS)).toBe(true);

    const netErr = createRemoteIntrospectionChecker({
      idpBaseUrl: 'https://id.swal.network',
      introspectKey: 'k1',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect(await netErr(SAMPLE_CLAIMS)).toBe(true);

    const noKey = createRemoteIntrospectionChecker({
      idpBaseUrl: 'https://id.swal.network',
      introspectKey: '',
      fetchImpl: async () => new Response(JSON.stringify({ active: true }), { status: 200 }),
    });
    expect(await noKey(SAMPLE_CLAIMS)).toBe(true);
  });
});
