// @swal/agent-kit/governance — Canonical JSON serialization, SHA-256 approval hash (ADR-032) & tamper-evident audit chain.
import { sha256Hex } from '../auth/pkce';
import type { AuditChainEntry } from './types';

/**
 * Serializes any JSON-compatible value with recursively sorted object keys
 * so semantically identical payloads always produce the same hash.
 */
export function canonicalJson(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v !== null && typeof v === 'object') {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        const entry = (v as Record<string, unknown>)[key];
        if (entry !== undefined) {
          sorted[key] = normalize(entry);
        }
      }
      return sorted;
    }
    return v;
  };
  return JSON.stringify(normalize(value ?? {}));
}

export interface ApprovalHashInput {
  tool: string;
  method: string;
  path: string;
  body: unknown;
  operationKey?: string | null;
}

/**
 * Computes the canonical SHA-256 hash binding an approval request to its exact executable payload.
 */
export async function computeApprovalHash(input: ApprovalHashInput): Promise<string> {
  const bodyJson = typeof input.body === 'string' ? input.body : canonicalJson(input.body);
  return sha256Hex(
    JSON.stringify([input.tool, input.method, input.path, bodyJson, input.operationKey ?? null]),
  );
}

/**
 * Computes a tamper-evident hash chain link for an audit log entry.
 */
export async function computeAuditChainHash(prevHash: string, entry: AuditChainEntry): Promise<string> {
  return sha256Hex(`${prevHash}|${canonicalJson(entry)}`);
}
