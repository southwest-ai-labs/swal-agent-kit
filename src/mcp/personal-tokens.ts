// @swal/agent-kit/mcp — Portable personal MCP tokens (SHA-256 + D1 + ephemeral ES256 session over FederatedMcpResourceServer)
import { generateSwalSigningKeyPair, signFederatedSwalToken } from '../auth/federated-token';
import { randomToken, sha256Hex } from '../auth/pkce';
import type { ActionRegistry } from '../registry';
import { D1RateLimiter, D1ResourceServerStore, type D1DatabaseLike } from './d1-store';
import { MemoryRateLimiter } from './memory-store';
import { FederatedMcpResourceServer, type ResourceAuditSink } from './resource-server';
import type { FailClosedRateLimiter } from './types';

export const PERSONAL_TOKEN_DAYS = [7, 30, 90] as const;
export const DEFAULT_MAX_PERSONAL_TOKENS = 10;
export const DEFAULT_MAX_PERSONAL_TOKEN_IPS = 10;
export const MAX_ALLOWED_IPS = DEFAULT_MAX_PERSONAL_TOKEN_IPS;
export const DEFAULT_PERSONAL_TOKEN_CALLS_PER_WINDOW = 1000;
export const DEFAULT_PERSONAL_TOKEN_WINDOW_SEC = 15 * 60;

export type PersonalTokenScope = 'read' | 'propose';

export interface PersonalMcpTokenView {
  id: string;
  name: string;
  scope: PersonalTokenScope;
  allowedIps: string[];
  createdAt: string;
  expiresAt: string;
  lastUsedOn: string | null;
}

export interface VerifiedPersonalMcpToken {
  id: string;
  name: string;
  scope: PersonalTokenScope;
  allowedIps: string[];
  userId: string;
  workspaceId: string;
  lastUsedOn: string | null;
}

export type PersonalTokenResult<T = undefined> =
  | (T extends undefined ? { ok: true } : { ok: true } & T)
  | { ok: false; status: number; code: string; message: string };

export const PERSONAL_MCP_TOKENS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'propose', 'leer', 'proponer')),
  allowed_ips TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_on TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_owner ON mcp_tokens (workspace_id, user_id, revoked_at, expires_at);
`.trim();

/** Additive D1 migration for existing apps adopting IP pinning on `mcp_tokens`. */
export const PERSONAL_MCP_TOKENS_ADD_ALLOWED_IPS_SQL =
  'ALTER TABLE mcp_tokens ADD COLUMN allowed_ips TEXT;';

const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_RE = /^[0-9a-f:]{2,45}$/i;

/**
 * Normalizes an IPv4 or IPv6 address (strips whitespace, brackets, IPv4 port, and `::ffff:` IPv4-mapped prefix).
 * Returns `null` if the input is not a valid IP address.
 */
export function normalizeIp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let ip = raw.trim().toLowerCase();
  if (!ip || ip.length > 64) return null;
  if (ip.startsWith('[') && ip.includes(']')) ip = ip.slice(1, ip.indexOf(']'));
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(':'));
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (IPV4_RE.test(ip)) return ip;
  if (ip.includes(':') && IPV6_RE.test(ip) && !ip.includes(':::')) return ip;
  return null;
}

/**
 * Extracts the client IP from standard proxy headers, prioritizing Cloudflare's `cf-connecting-ip`.
 */
export function extractClientIp(request: Request): string | null {
  const cf = normalizeIp(request.headers.get('cf-connecting-ip'));
  if (cf) return cf;
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const first = normalizeIp(xff.split(',')[0]);
    if (first) return first;
  }
  return normalizeIp(request.headers.get('x-real-ip'));
}

/**
 * Parses an allowlist of IPs from a string (comma/space/semicolon separated) or array.
 * Empty input or `'*'` returns `{ ok: true, ips: [] }` (any IP allowed).
 */
export function parseAllowedIpsInput(
  raw: unknown,
  maxIps = DEFAULT_MAX_PERSONAL_TOKEN_IPS,
): { ok: true; ips: string[] } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, ips: [] };
  const parts = Array.isArray(raw)
    ? raw.map((v) => String(v ?? '').trim()).filter(Boolean)
    : typeof raw === 'string'
      ? raw
          .split(/[\s,;]+/)
          .map((v) => v.trim())
          .filter(Boolean)
      : null;
  if (!parts) return { ok: false, message: 'Formato de IPs permitidas no válido.' };
  if (parts.length === 0 || (parts.length === 1 && parts[0] === '*')) return { ok: true, ips: [] };
  if (parts.length > maxIps) {
    return { ok: false, message: `Máximo ${maxIps} IPs permitidas por clave.` };
  }
  const unique = new Set<string>();
  for (const part of parts) {
    const norm = normalizeIp(part);
    if (!norm) {
      return { ok: false, message: `La IP «${part}» no es una dirección IPv4 o IPv6 válida.` };
    }
    unique.add(norm);
  }
  return { ok: true, ips: [...unique] };
}

export function deserializeAllowedIps(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => normalizeIp(s))
    .filter((s): s is string => s !== null);
}

/**
 * Fail-closed IP check: when `allowedIps` is non-empty, `callerIp` must normalize to one of them.
 */
export function isIpAllowed(callerIp: string | null, allowedIps: readonly string[]): boolean {
  if (allowedIps.length === 0) return true;
  const norm = normalizeIp(callerIp);
  return norm !== null && allowedIps.includes(norm);
}

/**
 * Normalizes Spanish or English personal token scopes (`leer`/`read`, `proponer`/`propose`).
 */
export function normalizePersonalTokenScope(raw: unknown): PersonalTokenScope | null {
  if (raw === 'read' || raw === 'leer') return 'read';
  if (raw === 'propose' || raw === 'proponer') return 'propose';
  return null;
}

export function isPersonalMcpToken(bearer: string | null, prefix: string): bearer is string {
  return Boolean(bearer && prefix.length > 0 && bearer.startsWith(prefix));
}

export function generatePersonalMcpTokenSecret(prefix: string, byteLength = 32): string {
  return `${prefix}${randomToken(byteLength)}`;
}

export function hashPersonalMcpToken(secret: string): Promise<string> {
  return sha256Hex(secret);
}

export interface D1PersonalTokenStoreOptions {
  prefix: string;
  maxTokens?: number;
  maxAllowedIps?: number;
  allowedDays?: readonly number[];
}

/**
 * Portable Cloudflare D1 personal token manager for SWAL apps (`scom_`, `shlf_`, etc.).
 * Stores only SHA-256 hashes; the raw secret is returned once at creation.
 */
export class D1PersonalTokenStore {
  private readonly prefix: string;
  private readonly maxTokens: number;
  private readonly maxAllowedIps: number;
  private readonly allowedDays: readonly number[];

  constructor(
    private readonly db: D1DatabaseLike,
    options: D1PersonalTokenStoreOptions,
  ) {
    this.prefix = options.prefix;
    this.maxTokens = options.maxTokens ?? DEFAULT_MAX_PERSONAL_TOKENS;
    this.maxAllowedIps = options.maxAllowedIps ?? DEFAULT_MAX_PERSONAL_TOKEN_IPS;
    this.allowedDays = options.allowedDays ?? PERSONAL_TOKEN_DAYS;
  }

  async listActive(
    workspaceId: string,
    userId: string,
    nowMs = Date.now(),
  ): Promise<PersonalMcpTokenView[]> {
    const res = await this.db
      .prepare(
        `SELECT id, name, scope, allowed_ips AS allowedIpsRaw, created_at AS createdAt, expires_at AS expiresAt, last_used_on AS lastUsedOn
           FROM mcp_tokens
          WHERE workspace_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?
          ORDER BY created_at DESC, id`,
      )
      .bind(workspaceId, userId, new Date(nowMs).toISOString())
      .all<{
        id: string;
        name: string;
        scope: string;
        allowedIpsRaw?: string | null;
        createdAt: string;
        expiresAt: string;
        lastUsedOn: string | null;
      }>();

    return (res.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      scope: normalizePersonalTokenScope(row.scope) ?? 'read',
      allowedIps: deserializeAllowedIps(row.allowedIpsRaw),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      lastUsedOn: row.lastUsedOn,
    }));
  }

  async create(input: {
    workspaceId: string;
    userId: string;
    name: string;
    scope: unknown;
    days: unknown;
    allowedIps?: unknown;
    creatorIp?: string | null;
    nowMs?: number;
  }): Promise<PersonalTokenResult<{ token: string; view: PersonalMcpTokenView }>> {
    const cleanName = input.name.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!cleanName) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID',
        message: 'Asigna un nombre a la clave para reconocerla.',
      };
    }

    const scope = normalizePersonalTokenScope(input.scope);
    if (!scope) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID',
        message: 'Elige un permiso válido (read/propose).',
      };
    }

    const days = Number(input.days);
    if (!this.allowedDays.includes(days)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID',
        message: `Duración no permitida. Valores válidos: ${this.allowedDays.join(', ')} días.`,
      };
    }

    const hasExplicitIps =
      Object.prototype.hasOwnProperty.call(input, 'allowedIps') && input.allowedIps !== undefined;
    const parsedIps = hasExplicitIps
      ? parseAllowedIpsInput(input.allowedIps, this.maxAllowedIps)
      : (() => {
          const norm = normalizeIp(input.creatorIp ?? null);
          return { ok: true as const, ips: norm ? [norm] : [] };
        })();
    if (!parsedIps.ok) {
      return { ok: false, status: 400, code: 'INVALID', message: parsedIps.message };
    }

    const nowMs = input.nowMs ?? Date.now();
    const secret = generatePersonalMcpTokenSecret(this.prefix);
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + days * 86_400_000).toISOString();
    const allowedIpsRaw = parsedIps.ips.length > 0 ? parsedIps.ips.join(',') : null;
    const view: PersonalMcpTokenView = {
      id: `mct_${crypto.randomUUID()}`,
      name: cleanName,
      scope,
      allowedIps: parsedIps.ips,
      createdAt,
      expiresAt,
      lastUsedOn: null,
    };

    const res = await this.db
      .prepare(
        `INSERT INTO mcp_tokens (id, token_hash, workspace_id, user_id, name, scope, allowed_ips, created_at, expires_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT COUNT(*) FROM mcp_tokens WHERE workspace_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?) < ?`,
      )
      .bind(
        view.id,
        await hashPersonalMcpToken(secret),
        input.workspaceId,
        input.userId,
        cleanName,
        scope,
        allowedIpsRaw,
        createdAt,
        expiresAt,
        input.workspaceId,
        input.userId,
        createdAt,
        this.maxTokens,
      )
      .run();

    if (!res.meta?.changes) {
      return {
        ok: false,
        status: 409,
        code: 'TOO_MANY',
        message: `Ya tienes ${this.maxTokens} claves activas. Revoca una antes de crear otra.`,
      };
    }

    return { ok: true, token: secret, view };
  }

  async revoke(
    workspaceId: string,
    userId: string,
    id: string,
    nowMs = Date.now(),
  ): Promise<PersonalTokenResult> {
    const res = await this.db
      .prepare(
        'UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ? AND revoked_at IS NULL',
      )
      .bind(new Date(nowMs).toISOString(), id, workspaceId, userId)
      .run();

    if (!res.meta?.changes) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Esa clave ya no está activa.' };
    }
    return { ok: true };
  }

  async verify(
    bearer: string,
    nowMs = Date.now(),
    callerIp: string | null = null,
  ): Promise<VerifiedPersonalMcpToken | null> {
    if (!isPersonalMcpToken(bearer, this.prefix)) return null;
    const row = await this.db
      .prepare(
        `SELECT id, name, scope, allowed_ips AS allowedIpsRaw, user_id AS userId, workspace_id AS workspaceId, last_used_on AS lastUsedOn
           FROM mcp_tokens
          WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
      )
      .bind(await hashPersonalMcpToken(bearer), new Date(nowMs).toISOString())
      .first<{
        id: string;
        name: string;
        scope: string;
        allowedIpsRaw?: string | null;
        userId: string;
        workspaceId: string;
        lastUsedOn: string | null;
      }>();

    if (!row) return null;
    const scope = normalizePersonalTokenScope(row.scope);
    if (!scope) return null;
    const allowedIps = deserializeAllowedIps(row.allowedIpsRaw);
    if (!isIpAllowed(callerIp, allowedIps)) return null;

    const today = new Date(nowMs).toISOString().slice(0, 10);
    if (row.lastUsedOn !== today) {
      await this.db
        .prepare('UPDATE mcp_tokens SET last_used_on = ? WHERE id = ?')
        .bind(today, row.id)
        .run();
    }

    return {
      id: row.id,
      name: row.name,
      scope,
      allowedIps,
      userId: row.userId,
      workspaceId: row.workspaceId,
      lastUsedOn: row.lastUsedOn,
    };
  }
}

export interface EphemeralPersonalSessionOptions<TContext> {
  serverName: string;
  serverVersion: string;
  issuer: string;
  resourceUrl: string;
  scopesSupported: readonly string[];
  grantedScopes: readonly string[];
  userId: string;
  tokenId: string;
  clientName: string;
  allowDirectWrite?: boolean;
  db?: D1DatabaseLike;
  rateLimiter?: FailClosedRateLimiter;
  auditSink?: ResourceAuditSink;
  resolveDomainContext: () => Promise<{ registry: ActionRegistry<TContext>; ctx: TContext }>;
}

let cachedEphemeralKeys: ReturnType<typeof generateSwalSigningKeyPair> | undefined;
const fallbackMemoryRateLimiter = new MemoryRateLimiter();

/**
 * Wraps an authenticated personal token or local session in a short-lived (60s) ES256 JWT
 * so it traverses the exact same `FederatedMcpResourceServer` checks, scopes, rate limits, and audit log.
 */
export async function createEphemeralPersonalMcpSession<TContext>(
  options: EphemeralPersonalSessionOptions<TContext>,
): Promise<{ server: FederatedMcpResourceServer<TContext>; bearer: string }> {
  const keys = await (cachedEphemeralKeys ??= generateSwalSigningKeyPair());
  const nowSec = Math.floor(Date.now() / 1000);
  const bearer = await signFederatedSwalToken(
    {
      iss: options.issuer,
      aud: options.resourceUrl,
      sub: options.userId,
      scope: options.grantedScopes.join(' '),
      jti: options.tokenId,
      client_name: options.clientName,
      allow_direct_write: options.allowDirectWrite ?? false,
      iat: nowSec,
      exp: nowSec + 60,
    },
    keys.privateKey,
  );

  const rateLimiter =
    options.rateLimiter ?? (options.db ? new D1RateLimiter(options.db) : fallbackMemoryRateLimiter);
  const auditSink = options.auditSink ?? (options.db ? new D1ResourceServerStore(options.db) : undefined);

  const server = new FederatedMcpResourceServer<TContext>({
    serverName: options.serverName,
    serverVersion: options.serverVersion,
    authorizationServerUrl: options.issuer,
    resourceUrl: options.resourceUrl,
    verifyKey: keys.publicKey,
    scopesSupported: options.scopesSupported,
    rateLimiter,
    ...(auditSink ? { auditSink } : {}),
    resolveDomainContext: async () => options.resolveDomainContext(),
  });

  return { server, bearer };
}
