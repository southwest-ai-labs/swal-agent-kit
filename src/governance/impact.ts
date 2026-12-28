// @swal/agent-kit/governance — Pure deterministic combiner for hybrid (deterministic + AI) impact evaluation.
import {
  GOVERNANCE_RISK_ORDER,
  type AiBusinessImpactVerdict,
  type ApprovalPolicy,
  type ChangeEnvelope,
  type CombinedImpactReport,
  type DeterministicImpactCheck,
  type GovernanceRiskLevel,
} from './types';

const VALID_RISKS = new Set<GovernanceRiskLevel>(['low', 'medium', 'high', 'critical']);

export function maxGovernanceRisk(...levels: Array<GovernanceRiskLevel | undefined>): GovernanceRiskLevel {
  let best: GovernanceRiskLevel = 'low';
  for (const lvl of levels) {
    if (lvl && GOVERNANCE_RISK_ORDER[lvl] > GOVERNANCE_RISK_ORDER[best]) {
      best = lvl;
    }
  }
  return best;
}

/**
 * Deterministically validates structured JSON returned by a private AI impact evaluator.
 */
export function parseAiImpactVerdict(raw: unknown): AiBusinessImpactVerdict | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.negativeProcessImpact !== 'boolean') return null;
  if (typeof obj.confidence !== 'number' || !Number.isFinite(obj.confidence) || obj.confidence < 0 || obj.confidence > 1) {
    return null;
  }
  if (typeof obj.recommendedRisk !== 'string' || !VALID_RISKS.has(obj.recommendedRisk as GovernanceRiskLevel)) {
    return null;
  }
  if (typeof obj.plainSummary !== 'string' || !obj.plainSummary.trim()) return null;

  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : [];

  return {
    modelId: typeof obj.modelId === 'string' && obj.modelId.trim() ? obj.modelId.trim() : 'impact-evaluator',
    negativeProcessImpact: obj.negativeProcessImpact,
    confidence: obj.confidence,
    recommendedRisk: obj.recommendedRisk as GovernanceRiskLevel,
    affectedTeams: list(obj.affectedTeams),
    plainSummary: obj.plainSummary.trim().slice(0, 600),
    negativeEffects: list(obj.negativeEffects),
    mitigations: list(obj.mitigations),
    recommendedExtraRoles: list(obj.recommendedExtraRoles),
  };
}

/**
 * Combines deterministic impact checks, optional AI verdict, and effective project policy.
 * Non-degradation rule: AI can only maintain or escalate risk/approvals, never downgrade a deterministic block.
 */
export function combineImpactAndPolicy(
  envelope: ChangeEnvelope,
  deterministic: DeterministicImpactCheck,
  policy: ApprovalPolicy,
  ai?: AiBusinessImpactVerdict,
  aiFallbackReason?: string,
): CombinedImpactReport {
  const blocking = deterministic.brokenInvariants.find((i) => i.severity === 'block');
  const finalRisk = maxGovernanceRisk(envelope.baseRisk, deterministic.blastRadius, ai?.recommendedRisk);

  let requiredApprovals = policy.minApprovals;
  const roles = new Set<string>(policy.requiredRoles);
  let requireMfa = policy.requireMfa;

  if (finalRisk === 'critical' || envelope.isPolicyChange) {
    requiredApprovals = Math.max(requiredApprovals, 2);
    requireMfa = true;
  } else if (finalRisk === 'high' || envelope.isFinancialExecution) {
    requireMfa = true;
  }

  if (ai?.negativeProcessImpact && ai.confidence >= 0.65) {
    requiredApprovals = Math.max(requiredApprovals, 2);
    for (const r of ai.recommendedExtraRoles) roles.add(r);
  }

  if (aiFallbackReason) {
    requiredApprovals = Math.max(requiredApprovals, 1);
  }

  const escalatedToParentProjectId = deterministic.crossesParentBoundary ? deterministic.parentProjectId : undefined;

  if (blocking) {
    return {
      deterministic,
      ...(ai ? { ai } : {}),
      ...(aiFallbackReason ? { aiFallbackReason } : {}),
      finalRisk,
      blocked: true,
      blockReason: blocking.message,
      requiredApprovals,
      requiredRoles: [...roles],
      requireMfa,
      ...(escalatedToParentProjectId ? { escalatedToParentProjectId } : {}),
      route: 'blocked',
    };
  }

  const auto = policy.autonomousReview;
  let route: CombinedImpactReport['route'] = 'human_approval';
  if (envelope.provenance.trigger.kind === 'bootstrap_session') {
    route = 'bootstrap_draft';
  } else if (
    auto?.enabled &&
    !auto.killSwitchActive &&
    !envelope.isFinancialExecution &&
    !envelope.isPolicyChange &&
    !aiFallbackReason &&
    GOVERNANCE_RISK_ORDER[finalRisk] <= GOVERNANCE_RISK_ORDER[auto.maxRiskAllowed]
  ) {
    route = 'agent_qa_review';
  } else if (
    policy.allowDelegatedAuth &&
    !envelope.isFinancialExecution &&
    !envelope.isPolicyChange &&
    !aiFallbackReason &&
    finalRisk === 'low'
  ) {
    route = 'delegated_execute';
  }

  return {
    deterministic,
    ...(ai ? { ai } : {}),
    ...(aiFallbackReason ? { aiFallbackReason } : {}),
    finalRisk,
    blocked: false,
    requiredApprovals,
    requiredRoles: [...roles],
    requireMfa,
    ...(escalatedToParentProjectId ? { escalatedToParentProjectId } : {}),
    route,
  };
}
