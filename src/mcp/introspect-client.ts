// @swal/agent-kit/mcp — Portable fail-closed revocation checker against Central SWAL IdP (/oauth/introspect)
import type { FederatedSwalClaims } from '../auth/federated-token';

export type IntrospectFetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface RemoteIntrospectionOptions {
  /** Base URL of Central SWAL IdP (e.g. https://id.swal.network) */
  idpBaseUrl: string;
  /** Shared service-to-service Bearer secret (SWAL_INTROSPECT_KEY) */
  introspectKey: string;
  /** Request timeout in ms (default 3000ms) */
  timeoutMs?: number;
  /** Fail-closed by default: network/5xx/timeout errors treat token as revoked (true) */
  failClosed?: boolean;
  /** Optional short-lived in-memory cache for active=true responses (default 0 = strict real-time check) */
  cacheTtlMs?: number;
  fetchImpl?: IntrospectFetchLike;
  nowFn?: () => number;
}

/**
 * Creates an `isRevoked(claims)` callback for `FederatedMcpResourceServer` that queries
 * `POST ${idpBaseUrl}/oauth/introspect`. Returns `true` (revoked) whenever the IdP says
 * `active !== true` or (in fail-closed mode) on any HTTP error, timeout or malformed body.
 */
export function createRemoteIntrospectionChecker(
  opts: RemoteIntrospectionOptions,
): (claims: FederatedSwalClaims) => Promise<boolean> {
  const base = opts.idpBaseUrl.trim().replace(/\/+$/, '');
  const endpoint = `${base}/oauth/introspect`;
  const timeoutMs = opts.timeoutMs ?? 3000;
  const failClosed = opts.failClosed ?? true;
  const cacheTtlMs = Math.max(0, opts.cacheTtlMs ?? 0);
  const fetchImpl: IntrospectFetchLike =
    opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const nowFn = opts.nowFn ?? (() => Date.now());

  const activeCache = new Map<string, number>();

  return async (claims: FederatedSwalClaims): Promise<boolean> => {
    if (!opts.introspectKey || !opts.introspectKey.trim()) {
      return failClosed;
    }

    const cacheKey = `${claims.sub}:${claims.jti}`;
    const now = nowFn();
    if (cacheTtlMs > 0) {
      const cachedUntil = activeCache.get(cacheKey);
      if (cachedUntil !== undefined && cachedUntil > now) {
        return false; // still within active cache window
      }
      activeCache.delete(cacheKey);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${opts.introspectKey.trim()}`,
        },
        body: JSON.stringify({ sub: claims.sub, jti: claims.jti }),
        signal: controller.signal,
      });

      if (!res.ok) {
        return failClosed;
      }

      const body: unknown = await res.json().catch(() => null);
      if (
        body &&
        typeof body === 'object' &&
        'active' in body &&
        (body as { active: unknown }).active === true
      ) {
        if (cacheTtlMs > 0) {
          activeCache.set(cacheKey, now + cacheTtlMs);
        }
        return false; // active -> NOT revoked
      }

      return true; // inactive or malformed -> revoked
    } catch {
      return failClosed;
    } finally {
      clearTimeout(timer);
    }
  };
}
