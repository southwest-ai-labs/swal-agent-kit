// @swal/agent-kit/governance — Portable contracts for agentic change governance,
// provenance, hierarchical projects/subprojects, M-of-N quorum, 1-click bootstrap & hybrid impact evaluation.

export type ChangeOrigin = 'manual' | 'agent' | 'system';

export type TriggerKind =
  | 'ui_action'
  | 'mcp_call'
  | 'bootstrap_session'
  | 'yolo_session'
  | 'schedule'
  | 'webhook'
  | 'cascade'
  | 'agent_chain';

export type GovernanceRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type AutonomyTier =
  | 'A1_READ'
  | 'A2_DELEGATED'
  | 'A2B_BOOTSTRAP_DRAFT'
  | 'A2C_AUTONOMOUS_AGENT_REVIEW'
  | 'A2D_YOLO_ADMIN_DIRECT'
  | 'A3_SINGLE_APPROVAL'
  | 'A4_QUORUM'
  | 'A5_POLICY_CHANGE';

export interface ChangeProvenance {
  origin: ChangeOrigin;
  actor: {
    userId?: string;
    agentId?: string;
    mcpClient?: string;
    serviceName?: string;
  };
  trigger: {
    kind: TriggerKind;
    reason: string;
    causeChangeId?: string;
    bootstrapSessionId?: string;
    yoloSessionId?: string;
    ruleId?: string;
  };
  accountableOwnerId: string;
  coOwnerIds?: string[];
  projectId?: string;
  projectPath?: string;
}

export interface ChangeEnvelope<TBody = Record<string, unknown>> {
  workspaceId: string;
  tool: string;
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  body: TBody;
  operationKey?: string | null;
  baseRisk: GovernanceRiskLevel;
  provenance: ChangeProvenance;
  isPolicyChange?: boolean;
  isFinancialExecution?: boolean;
  isDestructive?: boolean;
  isPublishAction?: boolean;
}

export interface BootstrapGrant {
  sessionId: string;
  workspaceId: string;
  projectId: string | null;
  grantedByUserId: string;
  agentTokenId: string;
  draftOnly: true;
  allowPublish: false;
  allowFinancialExecution: false;
  allowDelete: false;
  maxOps: number;
  usedOps: number;
  expiresAt: string;
  status: 'activa' | 'aprobada_en_lote' | 'revertida' | 'vencida';
}

export interface AutonomousReviewPolicy {
  enabled: boolean;
  allowedReviewerAgentIds: string[];
  maxRiskAllowed: 'low' | 'medium';
  maxDailyExecutions: number;
  allowFinancialExecution: false;
  killSwitchActive: boolean;
}

export interface ApprovalPolicy {
  policyId: string;
  projectId: string | null;
  actionPattern: string;
  minRisk: GovernanceRiskLevel;
  minApprovals: number;
  requiredRoles: string[];
  requiredUserIds?: string[];
  requireDistinctFromRequester: true;
  requireMfa: boolean;
  allowDelegatedAuth: boolean;
  autonomousReview?: AutonomousReviewPolicy;
  lockedByParent?: boolean;
  ttlMinutes: number;
}

export interface ApprovalVote {
  id: string;
  approvalId: string;
  voterType: 'human' | 'agent';
  voterId: string;
  voterRole: string;
  decision: 'aprobar' | 'rechazar';
  reason?: string;
  mfaVerified: boolean;
  votedAt: string;
}

export interface ApprovalRequestDescriptor {
  id: string;
  requestedByUserId?: string | null;
  requestedByAgentId?: string | null;
  requiredApprovals: number;
  requiredRoles: string[];
  requireMfa: boolean;
  expiresAt: string;
  riskLevel: GovernanceRiskLevel;
  isFinancialExecution?: boolean;
  isPolicyChange?: boolean;
}

export interface QuorumEvaluation {
  status: 'pendiente' | 'aprobada' | 'rechazada' | 'vencida';
  approvedCount: number;
  requiredApprovals: number;
  missingRoles: string[];
  rejectedBy?: string;
  ignoredVotes: Array<{ voteId: string; reason: string }>;
}

export interface DeterministicImpactCheck {
  blastRadius: GovernanceRiskLevel;
  affectedEntities: Array<{ kind: string; id: string; label?: string }>;
  affectedSubprojectIds: string[];
  affectedTeamRoles: string[];
  brokenInvariants: Array<{ code: string; severity: 'warn' | 'block'; message: string }>;
  crossesParentBoundary: boolean;
  parentProjectId?: string;
  metrics?: Record<string, number>;
}

export interface AiBusinessImpactVerdict {
  modelId: string;
  negativeProcessImpact: boolean;
  confidence: number;
  recommendedRisk: GovernanceRiskLevel;
  affectedTeams: string[];
  plainSummary: string;
  negativeEffects: string[];
  mitigations: string[];
  recommendedExtraRoles: string[];
}

export interface CombinedImpactReport {
  deterministic: DeterministicImpactCheck;
  ai?: AiBusinessImpactVerdict;
  aiFallbackReason?: string;
  finalRisk: GovernanceRiskLevel;
  blocked: boolean;
  blockReason?: string;
  requiredApprovals: number;
  requiredRoles: string[];
  requireMfa: boolean;
  escalatedToParentProjectId?: string;
  route: 'blocked' | 'bootstrap_draft' | 'agent_qa_review' | 'delegated_execute' | 'human_approval';
}

export interface ImpactEvaluatorPort<TCtx = unknown> {
  evaluateDeterministic(
    envelope: ChangeEnvelope,
    ctx: TCtx,
  ): Promise<DeterministicImpactCheck>;
  evaluateWithAi?(
    envelope: ChangeEnvelope,
    deterministic: DeterministicImpactCheck,
    ctx: TCtx,
  ): Promise<AiBusinessImpactVerdict | null>;
}

export interface AuditChainEntry {
  id: string;
  workspaceId: string;
  projectId?: string | null;
  origin: ChangeOrigin;
  actorId: string;
  triggerKind: TriggerKind;
  triggerReason: string;
  accountableOwnerId: string;
  action: string;
  entityKind: string;
  entityId: string;
  createdAt: string;
}

export const GOVERNANCE_RISK_ORDER: Record<GovernanceRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};
