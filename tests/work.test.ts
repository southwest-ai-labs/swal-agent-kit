import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { D1DatabaseLike } from '../src/mcp/d1-store';
import { D1WorkLeases, WORK_LEASE_SCHEMA_SQL, cleanAutonomyLevels, decideAutonomy, findWorkLoop, pendingBefore, suggestedAutonomy, type AutonomyClass } from '../src/work';

const CLASSES: AutonomyClass<'draft' | 'order' | 'pay'>[] = [
  { id: 'draft', suggested: 'auto' },
  { id: 'order', suggested: 'notify' },
  { id: 'pay', suggested: 'ask', locked: true },
];

describe('autonomy', () => {
  it('asks for everything until the owner chooses', () => {
    expect(decideAutonomy(CLASSES, null, ['draft'])).toEqual({ level: 'ask', because: 'draft' });
    expect(decideAutonomy(CLASSES, {}, ['draft']).level).toBe('ask');
    expect(decideAutonomy(CLASSES, suggestedAutonomy(CLASSES), []).level).toBe('ask');
  });

  it('lets the strictest class decide for the whole request', () => {
    const levels = suggestedAutonomy(CLASSES);
    expect(decideAutonomy(CLASSES, levels, ['draft']).level).toBe('auto');
    expect(decideAutonomy(CLASSES, levels, ['draft', 'order'])).toEqual({ level: 'notify', because: 'order' });
    expect(decideAutonomy(CLASSES, levels, ['draft', 'pay', 'order'])).toEqual({ level: 'ask', because: 'pay' });
    expect(decideAutonomy(CLASSES, { ...levels, draft: 'never' }, ['order', 'draft']).level).toBe('never');
  });

  it('never lowers a locked class, not even with a tampered row', () => {
    expect(decideAutonomy(CLASSES, { pay: 'auto' }, ['pay']).level).toBe('ask');
    expect(cleanAutonomyLevels(CLASSES, { pay: 'auto', draft: 'auto', order: 'whatever', other: 'auto' })).toEqual({ draft: 'auto' });
    expect(decideAutonomy(CLASSES, suggestedAutonomy(CLASSES), ['unknown' as 'draft']).level).toBe('ask');
  });
});

function leases() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(WORK_LEASE_SCHEMA_SQL);
  const statement = (sql: string, values: SQLInputValue[] = []) => ({
    bind: (...args: unknown[]) => statement(sql, args as SQLInputValue[]),
    first: async <T>() => (sqlite.prepare(sql).get(...values) as T | undefined) ?? null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  return new D1WorkLeases({ prepare: (sql: string) => statement(sql) } as unknown as D1DatabaseLike);
}
const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 10, minute));
const claim = (holderId: string, minute: number, workId = 'T-1', scopeId = 'ws') => ({ scopeId, workId, holderId, holderName: holderId.toUpperCase(), ttlSeconds: 1800, now: at(minute) });

describe('work leases', () => {
  it('gives the work to one agent, which can renew it', async () => {
    const store = leases();
    expect((await store.claim(claim('a', 0))).ok).toBe(true);
    expect(await store.claim(claim('b', 10))).toMatchObject({ ok: false, lease: { holderId: 'a', holderName: 'A' } });
    expect(await store.claim(claim('a', 20))).toMatchObject({ ok: true, lease: { claimedAt: at(0).toISOString(), expiresAt: at(50).toISOString() } });
    expect((await store.claim(claim('b', 0, 'T-2'))).ok).toBe(true);
    expect((await store.claim(claim('b', 10, 'T-1', 'other'))).ok).toBe(true);
    expect(await store.active('ws', at(25))).toHaveLength(2);
  });

  it('frees the work when the agent disappears or hands it back', async () => {
    const store = leases();
    await store.claim(claim('a', 0));
    expect(await store.get('ws', 'T-1', at(30))).toBeNull();
    expect(await store.claim(claim('b', 30))).toMatchObject({ ok: true, lease: { holderId: 'b', claimedAt: at(30).toISOString() } });
    await store.release('ws', 'T-1', 'a');
    expect(await store.get('ws', 'T-1', at(31))).not.toBeNull();
    await store.release('ws', 'T-1', 'b');
    expect(await store.get('ws', 'T-1', at(31))).toBeNull();
  });
});

describe('ready work', () => {
  it('waits only for unfinished work that still exists', () => {
    const waits = pendingBefore([{ id: 'a', done: true }, { id: 'b', done: false, after: ['a', 'gone'] }, { id: 'c', done: false, after: ['b'] }]);
    expect(Object.fromEntries(waits)).toEqual({ b: [], c: ['b'] });
  });

  it('finds loops, tolerates shared steps and long chains', () => {
    expect(findWorkLoop([{ id: 'a', done: false, after: ['b'] }, { id: 'b', done: false, after: ['a'] }])).toHaveLength(3);
    expect(findWorkLoop([{ id: 'a', done: false, after: ['a'] }])).toEqual(['a', 'a']);
    expect(findWorkLoop([{ id: 'a', done: false, after: ['b', 'c'] }, { id: 'b', done: false, after: ['d'] }, { id: 'c', done: false, after: ['d'] }, { id: 'd', done: false }])).toBeNull();
    expect(findWorkLoop(Array.from({ length: 20_000 }, (_, i) => ({ id: `${i}`, done: false, after: [`${i + 1}`] })))).toBeNull();
  });
});
