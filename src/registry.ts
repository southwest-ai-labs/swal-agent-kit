// @swal/agent-kit — Tool-First ActionRegistry (UI, Local WebGPU, JSON & MCP single source of truth)
import { ProposalStore } from './proposals';
import { assertSafeJsonTree, newId, stableHash } from './safety';
import type {
  ActionDescriptor,
  ActionRegistryManifest,
  AgentAction,
  AgentKitStoragePort,
  AgentProposal,
  AuditEntry,
  InvokeOptions,
  InvokeResponse,
  LlmToolDefinition,
  McpToolDefinition,
  ProposalStatus,
  UndoReceipt,
} from './types';

const ACTION_ID_RE = /^[a-z0-9]+(\.[a-zA-Z0-9]+){1,4}$/;
const MCP_NAME_RE = /^[a-z0-9_]+$/;

export class ActionRegistry<TContext = unknown> {
  private readonly byId = new Map<string, AgentAction<any, any, TContext>>();
  private readonly byMcp = new Map<string, AgentAction<any, any, TContext>>();
  private readonly store: ProposalStore;

  constructor(
    public readonly appId: string,
    storage: AgentKitStoragePort,
  ) {
    this.store = new ProposalStore(storage);
  }

  register<TInput, TOutput>(action: AgentAction<TInput, TOutput, TContext>): this {
    if (!ACTION_ID_RE.test(action.id)) {
      throw new Error(`Invalid action id "${action.id}"`);
    }
    if (!MCP_NAME_RE.test(action.mcpName)) {
      throw new Error(`Invalid mcpName "${action.mcpName}"`);
    }
    if (this.byId.has(action.id)) {
      throw new Error(`Duplicate action id "${action.id}"`);
    }
    if (this.byMcp.has(action.mcpName)) {
      throw new Error(`Duplicate mcpName "${action.mcpName}"`);
    }
    this.byId.set(action.id, action);
    this.byMcp.set(action.mcpName, action);
    return this;
  }

  get(id: string): AgentAction<any, any, TContext> | undefined {
    return this.byId.get(id);
  }

  getByMcpName(mcpName: string): AgentAction<any, any, TContext> | undefined {
    return this.byMcp.get(mcpName);
  }

  list(): ActionDescriptor[] {
    return Array.from(this.byId.values()).map((a) => ({
      id: a.id,
      mcpName: a.mcpName,
      version: a.version,
      title: a.title,
      description: a.description,
      risk: a.risk,
      requiredScopes: [...a.requiredScopes],
      reversible: a.reversible,
      requiresHumanApprovalByDefault: a.requiresHumanApprovalByDefault,
      inputSchema: a.inputSchema,
    }));
  }

  exportManifest(): ActionRegistryManifest {
    return {
      appId: this.appId,
      kitVersion: '1.0.0',
      actions: this.list(),
    };
  }

  exportMcpTools(): McpToolDefinition[] {
    return Array.from(this.byId.values()).map((a) => ({
      name: a.mcpName,
      description: a.description,
      inputSchema: a.inputSchema,
    }));
  }

  exportLlmToolDefinitions(): LlmToolDefinition[] {
    return Array.from(this.byId.values()).map((a) => ({
      type: 'function',
      function: {
        name: a.mcpName,
        description: a.description,
        parameters: a.inputSchema,
      },
    }));
  }

  async invoke<TOutput = unknown>(
    actionIdOrMcpName: string,
    rawInput: unknown,
    ctx: TContext,
    options: InvokeOptions,
  ): Promise<InvokeResponse<TOutput>> {
    const action = this.byId.get(actionIdOrMcpName) ?? this.byMcp.get(actionIdOrMcpName);
    if (!action) {
      return {
        status: 'error',
        code: 'UNKNOWN_ACTION',
        message: `Action "${actionIdOrMcpName}" is not registered.`,
      };
    }

    const now = options.now ?? new Date().toISOString();

    const safetyIssues = assertSafeJsonTree(rawInput);
    if (safetyIssues.length > 0) {
      return { status: 'invalid', issues: safetyIssues };
    }

    const validated = action.validate(rawInput, ctx);
    if (!validated.ok) {
      return { status: 'invalid', issues: validated.issues };
    }

    const shouldPropose =
      action.risk !== 'read' &&
      (options.mode === 'propose' ||
        (options.mode === undefined &&
          options.origin !== 'ui' &&
          action.requiresHumanApprovalByDefault));

    if (shouldPropose) {
      if (options.idempotencyKey) {
        const existing = await this.store.findByIdempotencyKey(options.idempotencyKey);
        if (existing) {
          const audit: AuditEntry = {
            id: newId('aud'),
            timestamp: now,
            actionId: action.id,
            mcpName: action.mcpName,
            origin: options.origin,
            actor: options.actor,
            risk: action.risk,
            status: 'proposed',
            entityIds: existing.diff.items.map((i) => i.entityId),
            beforeHash: null,
            afterHash: stableHash(existing.input),
            proposalId: existing.id,
            note: 'Idempotent replay returned existing proposal.',
          };
          return { status: 'proposed', proposal: existing, audit };
        }
      }

      const diff = action.preview
        ? await action.preview(validated.value, ctx)
        : {
            title: action.title,
            summary: action.description,
            items: [],
            hasCollisions: false,
            warnings: [],
          };

      const proposal: AgentProposal = {
        id: newId('prop'),
        actionId: action.id,
        origin: options.origin,
        actor: options.actor,
        createdAt: now,
        status: 'pending',
        input: validated.value,
        diff,
        idempotencyKey: options.idempotencyKey,
      };

      await this.store.addProposal(proposal);

      const audit: AuditEntry = {
        id: newId('aud'),
        timestamp: now,
        actionId: action.id,
        mcpName: action.mcpName,
        origin: options.origin,
        actor: options.actor,
        risk: action.risk,
        status: 'proposed',
        entityIds: diff.items.map((i) => i.entityId),
        beforeHash: null,
        afterHash: stableHash(validated.value),
        proposalId: proposal.id,
        note: diff.summary,
      };
      await this.store.appendAudit(audit);

      return { status: 'proposed', proposal, audit };
    }

    return this.executeAction<TOutput>(action, validated.value, ctx, options, now);
  }

  async approveProposal<TOutput = unknown>(
    proposalId: string,
    ctx: TContext,
    actor = 'user',
    now = new Date().toISOString(),
  ): Promise<InvokeResponse<TOutput>> {
    const proposal = await this.store.getProposal(proposalId);
    if (!proposal) {
      return { status: 'error', code: 'PROPOSAL_NOT_FOUND', message: `Proposal "${proposalId}" not found.` };
    }
    if (proposal.status !== 'pending') {
      return {
        status: 'error',
        code: 'PROPOSAL_ALREADY_RESOLVED',
        message: `Proposal "${proposalId}" is already ${proposal.status}.`,
      };
    }

    const action = this.byId.get(proposal.actionId);
    if (!action) {
      return { status: 'error', code: 'UNKNOWN_ACTION', message: `Action "${proposal.actionId}" not found.` };
    }

    const result = await this.executeAction<TOutput>(
      action,
      proposal.input,
      ctx,
      { origin: proposal.origin, actor, mode: 'direct', now },
      now,
      proposal.id,
    );

    if (result.status === 'ok') {
      await this.store.updateProposal({
        ...proposal,
        status: 'approved',
        resolvedAt: now,
        receiptId: result.receipt?.id,
      });
    }

    return result;
  }

  async rejectProposal(
    proposalId: string,
    reason?: string,
    actor = 'user',
    now = new Date().toISOString(),
  ): Promise<AgentProposal | undefined> {
    const proposal = await this.store.getProposal(proposalId);
    if (!proposal || proposal.status !== 'pending') return undefined;

    const action = this.byId.get(proposal.actionId);
    const updated: AgentProposal = {
      ...proposal,
      status: 'rejected',
      resolvedAt: now,
      resolutionNote: reason,
    };
    await this.store.updateProposal(updated);

    await this.store.appendAudit({
      id: newId('aud'),
      timestamp: now,
      actionId: proposal.actionId,
      mcpName: action?.mcpName ?? proposal.actionId,
      origin: proposal.origin,
      actor,
      risk: action?.risk ?? 'propose',
      status: 'rejected',
      entityIds: proposal.diff.items.map((i) => i.entityId),
      beforeHash: null,
      afterHash: null,
      proposalId: proposal.id,
      note: reason ?? 'Rejected by user.',
    });

    return updated;
  }

  async undoReceipt(
    receiptId: string,
    ctx: TContext,
    actor = 'user',
    now = new Date().toISOString(),
  ): Promise<{ ok: true; receipt: UndoReceipt } | { ok: false; code: string; message: string }> {
    const receipts = await this.store.listUndoReceipts();
    const receipt = receipts.find((r) => r.id === receiptId);
    if (!receipt) {
      return { ok: false, code: 'RECEIPT_NOT_FOUND', message: `Undo receipt "${receiptId}" not found.` };
    }
    if (receipt.revertedAt) {
      return { ok: false, code: 'ALREADY_REVERTED', message: `Undo receipt "${receiptId}" was already reverted.` };
    }
    const action = this.byId.get(receipt.actionId);
    if (!action || !action.undo) {
      return { ok: false, code: 'NOT_REVERSIBLE', message: `Action "${receipt.actionId}" does not support undo.` };
    }

    await action.undo(receipt.payload, ctx);
    const reverted = await this.store.markReceiptReverted(receipt.id, now);

    const proposals = await this.store.listProposals();
    const linked = proposals.find((p) => p.receiptId === receipt.id);
    if (linked) {
      await this.store.updateProposal({ ...linked, status: 'reverted', resolvedAt: now });
    }

    await this.store.appendAudit({
      id: newId('aud'),
      timestamp: now,
      actionId: action.id,
      mcpName: action.mcpName,
      origin: receipt.origin,
      actor,
      risk: action.risk,
      status: 'reverted',
      entityIds: [],
      beforeHash: null,
      afterHash: null,
      receiptId: receipt.id,
      proposalId: linked?.id,
      note: `Reverted: ${receipt.summary}`,
    });

    return { ok: true, receipt: reverted ?? { ...receipt, revertedAt: now } };
  }

  async undoLast(
    ctx: TContext,
    actor = 'user',
    now = new Date().toISOString(),
  ): Promise<{ ok: true; receipt: UndoReceipt } | { ok: false; code: string; message: string }> {
    const receipts = await this.store.listUndoReceipts();
    const latestActive = receipts.find((r) => !r.revertedAt);
    if (!latestActive) {
      return { ok: false, code: 'NOTHING_TO_UNDO', message: 'No active undo receipt available.' };
    }
    return this.undoReceipt(latestActive.id, ctx, actor, now);
  }

  listProposals(status?: ProposalStatus): Promise<AgentProposal[]> {
    return this.store.listProposals(status);
  }

  listAudit(limit = 50): Promise<AuditEntry[]> {
    return this.store.listAudit(limit);
  }

  listUndoReceipts(): Promise<UndoReceipt[]> {
    return this.store.listUndoReceipts();
  }

  private async executeAction<TOutput>(
    action: AgentAction<any, TOutput, TContext>,
    input: unknown,
    ctx: TContext,
    options: InvokeOptions,
    now: string,
    proposalId?: string,
  ): Promise<InvokeResponse<TOutput>> {
    try {
      const exec = await action.execute(input, ctx);
      let receipt: UndoReceipt | undefined;

      if (action.reversible && action.undo && exec.undoPayload !== undefined) {
        receipt = {
          id: newId('undo'),
          actionId: action.id,
          origin: options.origin,
          actor: options.actor,
          executedAt: now,
          summary: exec.summary,
          payload: exec.undoPayload,
        };
        await this.store.pushUndoReceipt(receipt);
      }

      const audit: AuditEntry = {
        id: newId('aud'),
        timestamp: now,
        actionId: action.id,
        mcpName: action.mcpName,
        origin: options.origin,
        actor: options.actor,
        risk: action.risk,
        status: 'ok',
        entityIds: exec.entityIds,
        beforeHash: exec.beforeSnapshot !== undefined ? stableHash(exec.beforeSnapshot) : null,
        afterHash: exec.afterSnapshot !== undefined ? stableHash(exec.afterSnapshot) : null,
        receiptId: receipt?.id,
        proposalId,
        note: exec.summary,
      };

      if (action.risk !== 'read') {
        await this.store.appendAudit(audit);
      }

      return { status: 'ok', output: exec.output, audit, receipt };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const audit: AuditEntry = {
        id: newId('aud'),
        timestamp: now,
        actionId: action.id,
        mcpName: action.mcpName,
        origin: options.origin,
        actor: options.actor,
        risk: action.risk,
        status: 'error',
        entityIds: [],
        beforeHash: null,
        afterHash: null,
        proposalId,
        note: message,
      };
      await this.store.appendAudit(audit);
      return { status: 'error', code: 'EXECUTION_FAILED', message, audit };
    }
  }
}
