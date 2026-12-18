// @swal/agent-kit — Proposal queue, audit log & undo ring buffer
import type {
  AgentKitStoragePort,
  AgentProposal,
  AuditEntry,
  ProposalStatus,
  UndoReceipt,
} from './types';

export const MAX_AUDIT_ENTRIES = 200;
export const MAX_UNDO_RECEIPTS = 50;
export const MAX_PROPOSALS = 100;

export class MemoryAgentStorage implements AgentKitStoragePort {
  private proposals: AgentProposal[] = [];
  private audit: AuditEntry[] = [];
  private receipts: UndoReceipt[] = [];

  async loadProposals(): Promise<AgentProposal[]> {
    return structuredClone(this.proposals);
  }

  async saveProposals(list: AgentProposal[]): Promise<void> {
    this.proposals = structuredClone(list);
  }

  async loadAudit(): Promise<AuditEntry[]> {
    return structuredClone(this.audit);
  }

  async saveAudit(list: AuditEntry[]): Promise<void> {
    this.audit = structuredClone(list);
  }

  async loadUndoReceipts(): Promise<UndoReceipt[]> {
    return structuredClone(this.receipts);
  }

  async saveUndoReceipts(list: UndoReceipt[]): Promise<void> {
    this.receipts = structuredClone(list);
  }
}

export class ProposalStore {
  constructor(private readonly storage: AgentKitStoragePort) {}

  async listProposals(status?: ProposalStatus): Promise<AgentProposal[]> {
    const all = await this.storage.loadProposals();
    return status ? all.filter((p) => p.status === status) : all;
  }

  async getProposal(id: string): Promise<AgentProposal | undefined> {
    const all = await this.storage.loadProposals();
    return all.find((p) => p.id === id);
  }

  async findByIdempotencyKey(key: string): Promise<AgentProposal | undefined> {
    const all = await this.storage.loadProposals();
    return all.find((p) => p.idempotencyKey === key);
  }

  async addProposal(proposal: AgentProposal): Promise<void> {
    const all = await this.storage.loadProposals();
    all.unshift(proposal);
    await this.storage.saveProposals(all.slice(0, MAX_PROPOSALS));
  }

  async updateProposal(updated: AgentProposal): Promise<void> {
    const all = await this.storage.loadProposals();
    const idx = all.findIndex((p) => p.id === updated.id);
    if (idx === -1) {
      all.unshift(updated);
    } else {
      all[idx] = updated;
    }
    await this.storage.saveProposals(all.slice(0, MAX_PROPOSALS));
  }

  async appendAudit(entry: AuditEntry): Promise<void> {
    const all = await this.storage.loadAudit();
    all.unshift(entry);
    await this.storage.saveAudit(all.slice(0, MAX_AUDIT_ENTRIES));
  }

  async listAudit(limit = 50): Promise<AuditEntry[]> {
    const all = await this.storage.loadAudit();
    return all.slice(0, Math.max(0, limit));
  }

  async pushUndoReceipt(receipt: UndoReceipt): Promise<void> {
    const all = await this.storage.loadUndoReceipts();
    all.unshift(receipt);
    await this.storage.saveUndoReceipts(all.slice(0, MAX_UNDO_RECEIPTS));
  }

  async listUndoReceipts(): Promise<UndoReceipt[]> {
    return this.storage.loadUndoReceipts();
  }

  async markReceiptReverted(receiptId: string, revertedAt: string): Promise<UndoReceipt | undefined> {
    const all = await this.storage.loadUndoReceipts();
    const target = all.find((r) => r.id === receiptId);
    if (!target) return undefined;
    target.revertedAt = revertedAt;
    await this.storage.saveUndoReceipts(all);
    return target;
  }
}
