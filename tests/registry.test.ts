import { describe, expect, it } from 'vitest';
import {
  ActionRegistry,
  MemoryAgentStorage,
  assertSafeJsonTree,
  scanRawJsonForForbiddenKeys,
} from '../src/index';

interface FakeCtx {
  items: Map<string, string>;
}

function makeRegistry() {
  const storage = new MemoryAgentStorage();
  const reg = new ActionRegistry<FakeCtx>('test-app', storage);

  reg.register<{ id: string; value: string }, { saved: string }>({
    id: 'demo.item.set',
    mcpName: 'demo_item_set',
    version: '1.0.0',
    title: 'Set demo item',
    description: 'Sets a value for a demo key with undo support.',
    risk: 'write',
    requiredScopes: ['demo:items:write'],
    reversible: true,
    requiresHumanApprovalByDefault: true,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'value'],
      properties: {
        id: { type: 'string', minLength: 1 },
        value: { type: 'string', minLength: 1 },
      },
    },
    validate(raw) {
      if (!raw || typeof raw !== 'object') {
        return { ok: false, issues: [{ path: '$', code: 'TYPE', message: 'Expected object' }] };
      }
      const obj = raw as Record<string, unknown>;
      if (typeof obj.id !== 'string' || typeof obj.value !== 'string') {
        return {
          ok: false,
          issues: [{ path: '$', code: 'FIELDS', message: 'id and value must be strings' }],
        };
      }
      return { ok: true, value: { id: obj.id, value: obj.value } };
    },
    preview(input, ctx) {
      const existed = ctx.items.has(input.id);
      return {
        title: 'Update demo item',
        summary: `${existed ? 'Update' : 'Add'} ${input.id}`,
        hasCollisions: existed,
        warnings: [],
        items: [
          {
            op: existed ? 'update' : 'add',
            entityType: 'item',
            entityId: input.id,
            label: input.id,
            summary: `value -> ${input.value}`,
          },
        ],
      };
    },
    execute(input, ctx) {
      const prev = ctx.items.get(input.id);
      ctx.items.set(input.id, input.value);
      return {
        output: { saved: input.value },
        entityIds: [input.id],
        summary: `Set ${input.id}=${input.value}`,
        beforeSnapshot: prev ?? null,
        afterSnapshot: input.value,
        undoPayload: { id: input.id, prev },
      };
    },
    undo(payload, ctx) {
      const { id, prev } = payload as { id: string; prev?: string };
      if (prev === undefined) {
        ctx.items.delete(id);
      } else {
        ctx.items.set(id, prev);
      }
    },
  });

  return reg;
}

describe('ActionRegistry registration', () => {
  it('rejects invalid ids, invalid mcp names and duplicates', () => {
    const reg = new ActionRegistry<FakeCtx>('test-app', new MemoryAgentStorage());
    const base = {
      mcpName: 'valid_name',
      version: '1.0.0',
      title: 't',
      description: 'd',
      risk: 'read' as const,
      requiredScopes: [],
      reversible: false,
      requiresHumanApprovalByDefault: false,
      inputSchema: { type: 'object' },
      validate: () => ({ ok: true as const, value: {} }),
      execute: () => ({ output: null, entityIds: [], summary: 'ok' }),
    };

    expect(() => reg.register({ ...base, id: 'Invalid ID' })).toThrow(/Invalid action id/);
    expect(() => reg.register({ ...base, id: 'demo.ok', mcpName: 'Bad-Name' })).toThrow(
      /Invalid mcpName/,
    );
    reg.register({ ...base, id: 'demo.ok' });
    expect(() => reg.register({ ...base, id: 'demo.ok', mcpName: 'other_name' })).toThrow(
      /Duplicate action id/,
    );
    expect(() => reg.register({ ...base, id: 'demo.other' })).toThrow(/Duplicate mcpName/);
  });
});

describe('ActionRegistry validation, execution, proposals, audit and undo', () => {
  it('enqueues proposal by default for non-UI callers, approves, audits and reverts cleanly', async () => {
    const reg = makeRegistry();
    const ctx: FakeCtx = { items: new Map([['k1', 'old']]) };

    const proposed = await reg.invoke(
      'demo.item.set',
      { id: 'k1', value: 'new' },
      ctx,
      { origin: 'mcp', actor: 'claude', idempotencyKey: 'idem-1' },
    );
    expect(proposed.status).toBe('proposed');
    expect(ctx.items.get('k1')).toBe('old');
    if (proposed.status !== 'proposed') throw new Error('expected proposed');

    // Idempotent replay does not create a duplicate proposal.
    const replay = await reg.invoke(
      'demo_item_set',
      { id: 'k1', value: 'new' },
      ctx,
      { origin: 'mcp', actor: 'claude', idempotencyKey: 'idem-1' },
    );
    expect(replay.status).toBe('proposed');
    expect(await reg.listProposals('pending')).toHaveLength(1);

    // UI direct calls execute immediately without a proposal.
    const direct = await reg.invoke(
      'demo.item.set',
      { id: 'k1', value: 'direct' },
      ctx,
      { origin: 'ui', actor: 'user', mode: 'direct' },
    );
    expect(direct.status).toBe('ok');
    expect(ctx.items.get('k1')).toBe('direct');
    if (direct.status !== 'ok') throw new Error('expected ok');
    expect(direct.receipt?.id).toBeDefined();

    // Approve pending proposal -> applies mutation and produces receipt.
    const approved = await reg.approveProposal(proposed.proposal.id, ctx, 'user');
    expect(approved.status).toBe('ok');
    expect(ctx.items.get('k1')).toBe('new');
    if (approved.status !== 'ok') throw new Error('expected approved ok');
    expect(approved.receipt?.id).toBeDefined();

    // Undo latest restores previous value and marks receipt/proposal reverted.
    const undone = await reg.undoLast(ctx, 'user');
    expect(undone.ok).toBe(true);
    expect(ctx.items.get('k1')).toBe('direct');

    const secondUndo = await reg.undoReceipt(approved.receipt!.id, ctx, 'user');
    expect(secondUndo.ok).toBe(false);
    if (!secondUndo.ok) expect(secondUndo.code).toBe('ALREADY_REVERTED');

    const audit = await reg.listAudit(20);
    expect(audit[0].status).toBe('reverted');
    expect(audit.some((a) => a.status === 'proposed')).toBe(true);
    expect(audit.some((a) => a.status === 'ok')).toBe(true);
  });

  it('rejects proposals and records unresolved approvals without mutating state', async () => {
    const reg = makeRegistry();
    const ctx: FakeCtx = { items: new Map() };

    const proposed = await reg.invoke(
      'demo.item.set',
      { id: 'k2', value: 'v' },
      ctx,
      { origin: 'local-ai', actor: 'model' },
    );
    if (proposed.status !== 'proposed') throw new Error('expected proposed');

    const rejected = await reg.rejectProposal(proposed.proposal.id, 'No gracias', 'user');
    expect(rejected?.status).toBe('rejected');
    expect(ctx.items.has('k2')).toBe(false);

    const approveAgain = await reg.approveProposal(proposed.proposal.id, ctx);
    expect(approveAgain.status).toBe('error');
    if (approveAgain.status === 'error') expect(approveAgain.code).toBe('PROPOSAL_ALREADY_RESOLVED');
  });

  it('rejects medical fields and prototype pollution keys', async () => {
    const reg = makeRegistry();
    const ctx: FakeCtx = { items: new Map() };

    const medRes = await reg.invoke(
      'demo.item.set',
      { id: 'k1', value: 'v', diagnosis: 'secret' },
      ctx,
      { origin: 'json-import', actor: 'model' },
    );
    expect(medRes.status).toBe('invalid');
    if (medRes.status === 'invalid') {
      expect(medRes.issues[0].code).toBe('FORBIDDEN_MEDICAL_FIELD');
    }

    const rawProto = scanRawJsonForForbiddenKeys('{"__proto__":{"polluted":true}}');
    expect(rawProto.some((i) => i.code === 'FORBIDDEN_PROTO_KEY')).toBe(true);

    const deep = assertSafeJsonTree({ a: { b: { c: { d: 1 } } } }, { maxDepth: 2 });
    expect(deep.some((i) => i.code === 'MAX_DEPTH_EXCEEDED')).toBe(true);
  });

  it('exports consistent manifest, MCP tools and LLM tool definitions', () => {
    const reg = makeRegistry();
    const manifest = reg.exportManifest();
    const mcp = reg.exportMcpTools();
    const llm = reg.exportLlmToolDefinitions();

    expect(manifest.kitVersion).toBe('1.0.0');
    expect(manifest.actions).toHaveLength(1);
    expect(mcp[0].name).toBe('demo_item_set');
    expect(llm[0].function.name).toBe('demo_item_set');
  });
});
