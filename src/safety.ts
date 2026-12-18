// @swal/agent-kit — Security hygiene, medical-field rejection & deterministic helpers
import type { ValidationIssue } from './types';

export const MAX_JSON_BYTES = 512 * 1024; // 512 KB
export const MAX_JSON_DEPTH = 12;

export const FORBIDDEN_PROTO_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const FORBIDDEN_MEDICAL_KEYS = new Set([
  'injury',
  'injuries',
  'diagnosis',
  'diagnoses',
  'medication',
  'medications',
  'symptom',
  'symptoms',
  'medical',
  'medicalnotes',
  'medical_notes',
  'clinical',
  'clinicaldata',
  'clinical_data',
  'prescription',
  'prescriptions',
  'pathology',
  'bloodpressure',
  'blood_pressure',
  'allergies',
  'allergy',
]);

export interface SafeTreeOptions {
  maxDepth?: number;
  maxBytes?: number;
  rejectMedicalKeys?: boolean;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 2;
}

/**
 * Inspects a parsed JSON value for prototype pollution keys, forbidden medical keys,
 * excessive nesting depth, non-finite numbers, and excessive payload size.
 * Never throws; returns structured ValidationIssue[].
 */
export function assertSafeJsonTree(
  value: unknown,
  opts: SafeTreeOptions = {},
): ValidationIssue[] {
  const maxDepth = opts.maxDepth ?? MAX_JSON_DEPTH;
  const maxBytes = opts.maxBytes ?? MAX_JSON_BYTES;
  const rejectMedicalKeys = opts.rejectMedicalKeys ?? true;
  const issues: ValidationIssue[] = [];

  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized === 'string' && utf8ByteLength(serialized) > maxBytes) {
      issues.push({
        path: '$',
        code: 'PAYLOAD_TOO_LARGE',
        message: `Payload exceeds maximum allowed size of ${maxBytes} bytes.`,
      });
      return issues;
    }
  } catch {
    issues.push({
      path: '$',
      code: 'NON_SERIALIZABLE',
      message: 'Payload cannot be serialized cleanly as JSON (possible circular reference).',
    });
    return issues;
  }

  function walk(node: unknown, path: string, depth: number): void {
    if (issues.length >= 50) return;

    if (depth > maxDepth) {
      issues.push({
        path,
        code: 'MAX_DEPTH_EXCEEDED',
        message: `JSON nesting exceeds maximum depth of ${maxDepth}.`,
      });
      return;
    }

    if (typeof node === 'number' && !Number.isFinite(node)) {
      issues.push({
        path,
        code: 'NON_FINITE_NUMBER',
        message: 'Numeric value must be finite (NaN/Infinity are not allowed).',
      });
      return;
    }

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }

    if (node !== null && typeof node === 'object') {
      const keys = Object.keys(node as Record<string, unknown>);
      for (const key of keys) {
        const childPath = path === '$' ? key : `${path}.${key}`;
        if (FORBIDDEN_PROTO_KEYS.has(key)) {
          issues.push({
            path: childPath,
            code: 'FORBIDDEN_PROTO_KEY',
            message: `Forbidden prototype key "${key}" is not allowed.`,
          });
          continue;
        }
        if (rejectMedicalKeys && FORBIDDEN_MEDICAL_KEYS.has(key.toLowerCase())) {
          issues.push({
            path: childPath,
            code: 'FORBIDDEN_MEDICAL_FIELD',
            message: `Medical or clinical field "${key}" is strictly prohibited in agent payloads.`,
          });
          continue;
        }
        walk((node as Record<string, unknown>)[key], childPath, depth + 1);
      }
    }
  }

  walk(value, '$', 0);
  return issues;
}

/**
 * Checks for raw "__proto__", "constructor", or "prototype" property names in JSON text
 * before JSON.parse drops/interprets "__proto__".
 */
export function scanRawJsonForForbiddenKeys(rawText: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const pattern = /"(__proto__|constructor|prototype)"\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(rawText)) !== null) {
    issues.push({
      path: '$',
      code: 'FORBIDDEN_PROTO_KEY',
      message: `Forbidden prototype key "${match[1]}" detected in raw JSON payload.`,
    });
    if (issues.length >= 10) break;
  }
  return issues;
}

/**
 * Deterministic 64-bit FNV-1a hex hash (runtime-agnostic: browser, worker, Node).
 */
export function stableHash(value: unknown): string {
  const canonical = canonicalStringify(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

let idCounter = 0;

export function newId(prefix: string): string {
  idCounter = (idCounter + 1) % 0xffff;
  const ts = Date.now().toString(36);
  const seq = idCounter.toString(36).padStart(3, '0');
  const rnd = Math.floor(Math.random() * 0xffffff)
    .toString(36)
    .padStart(5, '0');
  return `${prefix}-${ts}-${seq}${rnd}`;
}
