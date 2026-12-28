// @swal/agent-kit/governance — M-of-N quorum evaluation with separation of duties (human & QA agent).
import {
  GOVERNANCE_RISK_ORDER,
  type ApprovalPolicy,
  type ApprovalRequestDescriptor,
  type ApprovalVote,
  type QuorumEvaluation,
} from './types';

/**
 * Evaluates an immutable list of votes against an approval request and effective policy.
 * Enforces: fail-closed expiry, separation of duties (human & agent), MFA, required roles, and M-of-N quorum.
 */
export function evaluateApprovalQuorum(
  request: ApprovalRequestDescriptor,
  votes: readonly ApprovalVote[],
  policy?: Pick<ApprovalPolicy, 'autonomousReview'>,
  nowIso: string = new Date().toISOString(),
): QuorumEvaluation {
  const nowMs = Date.parse(nowIso);
  const expMs = Date.parse(request.expiresAt);
  if (Number.isFinite(nowMs) && Number.isFinite(expMs) && nowMs > expMs) {
    return {
      status: 'vencida',
      approvedCount: 0,
      requiredApprovals: request.requiredApprovals,
      missingRoles: [...request.requiredRoles],
      ignoredVotes: [],
    };
  }

  const ignoredVotes: Array<{ voteId: string; reason: string }> = [];
  const validApprovals = new Map<string, ApprovalVote>();
  const satisfiedRoles = new Set<string>();

  for (const vote of votes) {
    // 1. Separación de deberes: ni un humano ni un agente pueden votar su propia solicitud
    if (vote.voterType === 'human' && request.requestedByUserId && vote.voterId === request.requestedByUserId) {
      ignoredVotes.push({ voteId: vote.id, reason: 'SELF_APPROVAL_FORBIDDEN' });
      continue;
    }
    if (vote.voterType === 'agent' && request.requestedByAgentId && vote.voterId === request.requestedByAgentId) {
      ignoredVotes.push({ voteId: vote.id, reason: 'AGENT_SELF_APPROVAL_FORBIDDEN' });
      continue;
    }

    // 2. Validación de voto de Agente Revisor QA (solo proyectos autónomos habilitados, sin dinero ni políticas)
    if (vote.voterType === 'agent') {
      const auto = policy?.autonomousReview;
      const allowedRisk = auto?.maxRiskAllowed ?? 'low';
      if (
        !auto?.enabled ||
        auto.killSwitchActive ||
        request.isFinancialExecution ||
        request.isPolicyChange ||
        GOVERNANCE_RISK_ORDER[request.riskLevel] > GOVERNANCE_RISK_ORDER[allowedRisk] ||
        !auto.allowedReviewerAgentIds.includes(vote.voterId)
      ) {
        ignoredVotes.push({ voteId: vote.id, reason: 'AGENT_REVIEW_NOT_PERMITTED' });
        continue;
      }
    }

    // 3. Rechazo explícito cierra inmediatamente la solicitud
    if (vote.decision === 'rechazar') {
      return {
        status: 'rechazada',
        approvedCount: validApprovals.size,
        requiredApprovals: request.requiredApprovals,
        missingRoles: request.requiredRoles.filter((r) => !satisfiedRoles.has(r)),
        rejectedBy: `${vote.voterType}:${vote.voterId}`,
        ignoredVotes,
      };
    }

    // 4. MFA obligatorio para votos humanos si la solicitud lo exige
    if (vote.voterType === 'human' && request.requireMfa && !vote.mfaVerified) {
      ignoredVotes.push({ voteId: vote.id, reason: 'MFA_REQUIRED' });
      continue;
    }

    const dedupKey = `${vote.voterType}:${vote.voterId}`;
    if (!validApprovals.has(dedupKey)) {
      validApprovals.set(dedupKey, vote);
      if (vote.voterRole) satisfiedRoles.add(vote.voterRole);
    }
  }

  const missingRoles = request.requiredRoles.filter((r) => !satisfiedRoles.has(r));
  const approvedCount = validApprovals.size;
  const quorumMet = approvedCount >= request.requiredApprovals && missingRoles.length === 0;

  return {
    status: quorumMet ? 'aprobada' : 'pendiente',
    approvedCount,
    requiredApprovals: request.requiredApprovals,
    missingRoles,
    ignoredVotes,
  };
}
