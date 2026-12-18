// @swal/agent-kit — Portable core types (zero framework or domain dependencies)

export type ActionRisk = 'read' | 'propose' | 'write';

export type ActionOrigin = 'ui' | 'local-ai' | 'json-import' | 'mcp' | 'system';

export type ExecutionMode = 'propose' | 'direct';

export interface JsonSchema {
  type?: string | string[];
  const?: unknown;
  enum?: readonly unknown[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  format?: string;
}

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
  suggestions?: string[];
}

export type ValidationResult<T> =
  | { ok: true; value: T; warnings?: string[] }
  | { ok: false; issues: ValidationIssue[] };

export type DiffOperation = 'add' | 'update' | 'remove' | 'collision';

export interface ProposalDiffItem {
  op: DiffOperation;
  entityType: string;
  entityId: string;
  label: string;
  summary: string;
  details?: string[];
}

export interface ProposalDiff {
  title: string;
  summary: string;
  items: ProposalDiffItem[];
  hasCollisions: boolean;
  warnings: string[];
}

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'reverted';

export interface AgentProposal<TInput = unknown> {
  id: string;
  actionId: string;
  origin: ActionOrigin;
  actor: string;
  createdAt: string;
  status: ProposalStatus;
  input: TInput;
  diff: ProposalDiff;
  idempotencyKey?: string;
  resolvedAt?: string;
  resolutionNote?: string;
  receiptId?: string;
}

export interface UndoReceipt {
  id: string;
  actionId: string;
  origin: ActionOrigin;
  actor: string;
  executedAt: string;
  summary: string;
  payload: unknown;
  revertedAt?: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  actionId: string;
  mcpName: string;
  origin: ActionOrigin;
  actor: string;
  risk: ActionRisk;
  status: 'ok' | 'proposed' | 'rejected' | 'error' | 'reverted';
  entityIds: string[];
  beforeHash: string | null;
  afterHash: string | null;
  receiptId?: string;
  proposalId?: string;
  note?: string;
}

export interface ActionExecutionResult<TOutput = unknown> {
  output: TOutput;
  entityIds: string[];
  summary: string;
  beforeSnapshot?: unknown;
  afterSnapshot?: unknown;
  undoPayload?: unknown;
}

export interface AgentAction<TInput = unknown, TOutput = unknown, TContext = unknown> {
  id: string;
  mcpName: string;
  version: string;
  title: string;
  description: string;
  risk: ActionRisk;
  requiredScopes: readonly string[];
  reversible: boolean;
  requiresHumanApprovalByDefault: boolean;
  inputSchema: JsonSchema;
  validate(input: unknown, ctx: TContext): ValidationResult<TInput>;
  preview?(input: TInput, ctx: TContext): Promise<ProposalDiff> | ProposalDiff;
  execute(input: TInput, ctx: TContext): Promise<ActionExecutionResult<TOutput>> | ActionExecutionResult<TOutput>;
  undo?(undoPayload: unknown, ctx: TContext): Promise<void> | void;
}

export interface InvokeOptions {
  origin: ActionOrigin;
  actor: string;
  mode?: ExecutionMode;
  idempotencyKey?: string;
  now?: string;
}

export type InvokeResponse<TOutput = unknown> =
  | { status: 'ok'; output: TOutput; audit: AuditEntry; receipt?: UndoReceipt }
  | { status: 'proposed'; proposal: AgentProposal; audit: AuditEntry }
  | { status: 'invalid'; issues: ValidationIssue[]; audit?: AuditEntry }
  | { status: 'error'; code: string; message: string; audit?: AuditEntry };

export interface ActionDescriptor {
  id: string;
  mcpName: string;
  version: string;
  title: string;
  description: string;
  risk: ActionRisk;
  requiredScopes: string[];
  reversible: boolean;
  requiresHumanApprovalByDefault: boolean;
  inputSchema: JsonSchema;
}

export interface ActionRegistryManifest {
  appId: string;
  kitVersion: '1.0.0';
  actions: ActionDescriptor[];
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface LlmToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: JsonSchema;
  };
}

export interface AgentKitStoragePort {
  loadProposals(): Promise<AgentProposal[]>;
  saveProposals(list: AgentProposal[]): Promise<void>;
  loadAudit(): Promise<AuditEntry[]>;
  saveAudit(list: AuditEntry[]): Promise<void>;
  loadUndoReceipts(): Promise<UndoReceipt[]>;
  saveUndoReceipts(list: UndoReceipt[]): Promise<void>;
}
