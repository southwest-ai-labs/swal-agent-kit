import { describe, expect, it } from 'vitest';
import { ALWAYS_EXCLUDED_SYNC_KEYS, filterScopedMcpPayload } from '../src/auth/e2ee-boundary';

describe('E2EE vs Scoped MCP boundary', () => {
  const source: Record<string, unknown> = {
    profile: {
      displayName: 'Ada',
      privateNotes: 'no salir',
      password: 'hunter2',
      diagnosis: 'no permitido',
      vitals: { bloodPressure: '120/80', heartRate: 70 },
    },
    logs: {
      entries: [
        { label: 'ok', apiKey: 'sk-nested-secret', email: 'nested@example.com' },
        { label: 'ok2', token: 'abc' },
      ],
    },
    privateNotes: 'top-level secret',
    email: 'ada@example.com',
    apiKey: 'sk-live',
    unknownNamespace: { anything: true },
  };

  it('strict-e2ee strips everything to an empty payload', () => {
    const result = filterScopedMcpPayload(source, 'strict-e2ee', ['profile', 'logs']);
    expect(result.mode).toBe('strict-e2ee');
    expect(result.payload).toEqual({});
    expect(result.allowedKeys).toEqual([]);
    expect(result.strippedKeys).toEqual(Object.keys(source));
  });

  it('scoped-mcp-cloud keeps only allowed namespaces and removes sensitive nested keys', () => {
    const result = filterScopedMcpPayload(source, 'scoped-mcp-cloud', [
      'profile',
      'logs',
      'privateNotes',
      'email',
    ]);

    expect(result.mode).toBe('scoped-mcp-cloud');
    expect(result.allowedKeys).toEqual(['profile', 'logs']);
    expect(result.payload).toEqual({
      profile: {
        displayName: 'Ada',
        vitals: { heartRate: 70 },
      },
      logs: {
        entries: [{ label: 'ok' }, { label: 'ok2' }],
      },
    });
    // Disallowed namespace plus sensitive top-level keys are stripped.
    expect(result.strippedKeys).toEqual(
      expect.arrayContaining(['privateNotes', 'email', 'apiKey', 'unknownNamespace']),
    );
    // Nested sensitive fields and medical keys are stripped with their paths reported.
    expect(result.strippedKeys).toEqual(
      expect.arrayContaining([
        'profile.privateNotes',
        'profile.password',
        'profile.diagnosis',
        'profile.vitals.bloodPressure',
        'logs.entries[0].apiKey',
        'logs.entries[0].email',
        'logs.entries[1].token',
      ]),
    );
    expect(JSON.stringify(result.payload).toLowerCase()).not.toContain('secret');
    expect(JSON.stringify(result.payload).toLowerCase()).not.toContain('bloodpressure');
  });

  it('exposes the privacy exclusion list including credentials and private fields', () => {
    for (const key of [
      'privateNotes',
      'postureDiary',
      'vaultPassphrase',
      'apiKey',
      'email',
      'password',
    ]) {
      expect(ALWAYS_EXCLUDED_SYNC_KEYS.has(key)).toBe(true);
    }
  });
});
