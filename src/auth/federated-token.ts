// @swal/agent-kit/auth — WebCrypto Federated SWAL Identity JWT minting & strict audience verification (RFC 8707)
import { isPlainObject } from '../safety';
import { base64UrlEncode } from './pkce';

export interface FederatedSwalClaims {
  /** Issuer URL of Central SWAL Identity Provider (e.g. https://id.swal.network) */
  iss: string;
  /** Global SWAL user identifier shared across all SWAL ecosystem apps */
  sub: string;
  /** Strict MCP Resource URL audience for a single target app (e.g. https://mcp.app.swal.network/mcp) */
  aud: string;
  /** Space-separated OAuth 2.1 scopes granted for this target app */
  scope: string;
  /** Unique connection/token ID for revocation & audit */
  jti: string;
  /** Client app/agent name (e.g. "Gemini", "Claude", "Xavier") */
  client_name: string;
  /** Optional app-specific role (e.g. "admin" | "technician") */
  role?: string;
  /** Whether direct writes (without human approval queue) were explicitly granted */
  allow_direct_write?: boolean;
  /** Issued-at Unix seconds */
  iat: number;
  /** Expiration Unix seconds */
  exp: number;
}

export type VerifyFederatedTokenResult =
  | { ok: true; claims: FederatedSwalClaims; scopes: string[] }
  | {
      ok: false;
      code:
        | 'MALFORMED'
        | 'INVALID_SIGNATURE'
        | 'EXPIRED'
        | 'ISSUER_MISMATCH'
        | 'AUDIENCE_MISMATCH'
        | 'REVOKED';
      message: string;
    };

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function base64UrlDecode(segment: string): Uint8Array {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function encodeJsonSegment(obj: unknown): string {
  return base64UrlEncode(TEXT_ENCODER.encode(JSON.stringify(obj)));
}

function decodeJsonSegment(segment: string): unknown {
  return JSON.parse(TEXT_DECODER.decode(base64UrlDecode(segment)));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function generateSwalSigningKeyPair(): Promise<{
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicJwk: JsonWebKey;
}> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, publicJwk };
}

export async function importSwalPublicJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify'],
  );
}

export async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

/**
 * Signs a federated SWAL MCP access token using ES256 (ECDSA P-256) or HS256.
 */
export async function signFederatedSwalToken(
  claims: FederatedSwalClaims,
  key: CryptoKey,
  alg: 'ES256' | 'HS256' = 'ES256',
): Promise<string> {
  const headerSegment = encodeJsonSegment({ alg, typ: 'at+jwt' });
  const payloadSegment = encodeJsonSegment(claims);
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const data = TEXT_ENCODER.encode(signingInput);

  const signature =
    alg === 'ES256'
      ? await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, data)
      : await crypto.subtle.sign('HMAC', key, data);

  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export interface VerifyTokenOptions {
  expectedIssuer: string;
  expectedAudience: string;
  verifyKey: CryptoKey;
  alg?: 'ES256' | 'HS256';
  nowSec?: number;
  clockSkewSec?: number;
  /** Optional hook to check revocation / global user kill switch on the IdP */
  isRevoked?: (claims: FederatedSwalClaims) => Promise<boolean> | boolean;
}

/**
 * Verifies a federated SWAL access token with strict cryptographic signature,
 * expiration, issuer, audience (RFC 8707), and optional revocation checks.
 */
export async function verifyFederatedSwalToken(
  token: string,
  opts: VerifyTokenOptions,
): Promise<VerifyFederatedTokenResult> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, code: 'MALFORMED', message: 'Token must be a 3-part JWT.' };
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  let header: unknown;
  let payload: unknown;
  try {
    header = decodeJsonSegment(headerSeg);
    payload = decodeJsonSegment(payloadSeg);
  } catch {
    return { ok: false, code: 'MALFORMED', message: 'Invalid base64url JSON in JWT.' };
  }

  const expectedAlg = opts.alg ?? 'ES256';
  if (!isPlainObject(header) || header.alg !== expectedAlg) {
    return { ok: false, code: 'INVALID_SIGNATURE', message: `Unsupported or mismatched JWT alg (expected ${expectedAlg}).` };
  }

  let sigBytes: Uint8Array;
  try {
    sigBytes = base64UrlDecode(sigSeg);
  } catch {
    return { ok: false, code: 'MALFORMED', message: 'Invalid signature encoding.' };
  }

  const data = TEXT_ENCODER.encode(`${headerSeg}.${payloadSeg}`);
  const sigBuf = toArrayBuffer(sigBytes);
  const validSig =
    expectedAlg === 'ES256'
      ? await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, opts.verifyKey, sigBuf, data)
      : await crypto.subtle.verify('HMAC', opts.verifyKey, sigBuf, data);

  if (!validSig) {
    return { ok: false, code: 'INVALID_SIGNATURE', message: 'JWT signature verification failed.' };
  }

  if (
    !isPlainObject(payload) ||
    typeof payload.iss !== 'string' ||
    typeof payload.sub !== 'string' ||
    typeof payload.aud !== 'string' ||
    typeof payload.scope !== 'string' ||
    typeof payload.jti !== 'string' ||
    typeof payload.client_name !== 'string' ||
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number'
  ) {
    return { ok: false, code: 'MALFORMED', message: 'Missing required SWAL JWT claims.' };
  }

  const claims: FederatedSwalClaims = {
    iss: payload.iss,
    sub: payload.sub,
    aud: payload.aud,
    scope: payload.scope,
    jti: payload.jti,
    client_name: payload.client_name,
    role: typeof payload.role === 'string' ? payload.role : undefined,
    allow_direct_write: Boolean(payload.allow_direct_write),
    iat: payload.iat,
    exp: payload.exp,
  };

  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const skew = opts.clockSkewSec ?? 30;
  if (claims.exp + skew <= nowSec) {
    return { ok: false, code: 'EXPIRED', message: 'SWAL access token has expired.' };
  }

  const norm = (u: string) => u.trim().replace(/\/+$/, '');
  if (norm(claims.iss) !== norm(opts.expectedIssuer)) {
    return { ok: false, code: 'ISSUER_MISMATCH', message: 'Token issuer does not match trusted SWAL Identity Provider.' };
  }

  if (norm(claims.aud) !== norm(opts.expectedAudience)) {
    return {
      ok: false,
      code: 'AUDIENCE_MISMATCH',
      message: 'Token audience is bound to a different SWAL application (cross-app replay denied).',
    };
  }

  if (opts.isRevoked && (await opts.isRevoked(claims))) {
    return { ok: false, code: 'REVOKED', message: 'Connection or user SWAL MCP access has been revoked.' };
  }

  const scopes = claims.scope
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return { ok: true, claims, scopes };
}
