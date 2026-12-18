// @swal/agent-kit/auth — Strict E2EE vs Scoped Cloud MCP data boundary sanitizer
import { FORBIDDEN_MEDICAL_KEYS, isPlainObject } from '../safety';
import type { SyncPrivacyMode } from './types';

export const ALWAYS_EXCLUDED_SYNC_KEYS = new Set([
  'strava',
  'stravaTokens',
  'stravaActivities',
  'privateNotes',
  'private_notes',
  'dietaryProfile',
  'dietary-profile',
  'postureDiary',
  'posture-diary',
  'blurredThumbnail',
  'blurredDataUrl',
  'fullOverlayDataUrl',
  'visionFrames',
  'vaultPassphrase',
  'passphrase',
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'bearerToken',
  'apiKey',
  'api_key',
  'byokConfig',
  'providerConfig',
  'agent-provider-config',
  'secret',
  'pii',
  'email',
  'phone',
  'address',
]);

export interface SyncEnvelopePreview {
  mode: SyncPrivacyMode;
  allowedKeys: string[];
  strippedKeys: string[];
  payload: Record<string, unknown>;
}

export function filterScopedMcpPayload(
  source: Record<string, unknown>,
  mode: SyncPrivacyMode,
  allowedTopLevelNamespaces: readonly string[],
): SyncEnvelopePreview {
  if (mode === 'strict-e2ee') {
    return {
      mode,
      allowedKeys: [],
      strippedKeys: Object.keys(source),
      payload: {},
    };
  }

  const allowedSet = new Set(allowedTopLevelNamespaces);
  const strippedKeys: string[] = [];
  const payload: Record<string, unknown> = {};

  function sanitizeNode(node: unknown, path: string): unknown {
    if (Array.isArray(node)) {
      return node.map((item, idx) => sanitizeNode(item, `${path}[${idx}]`));
    }
    if (!isPlainObject(node)) {
      return node;
    }
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      const lower = k.toLowerCase();
      if (
        ALWAYS_EXCLUDED_SYNC_KEYS.has(k) ||
        ALWAYS_EXCLUDED_SYNC_KEYS.has(lower) ||
        FORBIDDEN_MEDICAL_KEYS.has(lower)
      ) {
        strippedKeys.push(`${path}.${k}`);
        continue;
      }
      clean[k] = sanitizeNode(v, `${path}.${k}`);
    }
    return clean;
  }

  for (const [key, value] of Object.entries(source)) {
    const lower = key.toLowerCase();
    if (
      !allowedSet.has(key) ||
      ALWAYS_EXCLUDED_SYNC_KEYS.has(key) ||
      ALWAYS_EXCLUDED_SYNC_KEYS.has(lower) ||
      FORBIDDEN_MEDICAL_KEYS.has(lower)
    ) {
      strippedKeys.push(key);
      continue;
    }
    payload[key] = sanitizeNode(value, key);
  }

  return {
    mode,
    allowedKeys: Object.keys(payload),
    strippedKeys,
    payload,
  };
}
