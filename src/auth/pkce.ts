// @swal/agent-kit/auth — WebCrypto SHA-256, OAuth 2.1 PKCE S256 & constant-time helpers

const TEXT_ENCODER = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(input));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function computePkceChallengeS256(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(codeVerifier));
  return base64UrlEncode(new Uint8Array(digest));
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Validates OAuth 2.1 PKCE S256 code_verifier against stored code_challenge.
 * RFC 7636 requires verifier length 43..128 characters from [A-Za-z0-9._~-].
 */
export async function verifyPkceS256(
  codeVerifier: string,
  expectedChallenge: string,
): Promise<boolean> {
  if (
    typeof codeVerifier !== 'string' ||
    codeVerifier.length < 43 ||
    codeVerifier.length > 128 ||
    !/^[A-Za-z0-9._~-]+$/.test(codeVerifier)
  ) {
    return false;
  }
  const computed = await computePkceChallengeS256(codeVerifier);
  return constantTimeEqual(computed, expectedChallenge);
}

export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
  method: 'S256';
}> {
  const codeVerifier = randomToken(48);
  const codeChallenge = await computePkceChallengeS256(codeVerifier);
  return { codeVerifier, codeChallenge, method: 'S256' };
}
