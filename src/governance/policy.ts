// @swal/agent-kit/governance — Hierarchical project/subproject policy inheritance (monotonic security).
import type { ApprovalPolicy, AutonomousReviewPolicy } from './types';

function mergeAutonomousReview(
  parent?: AutonomousReviewPolicy,
  child?: AutonomousReviewPolicy,
  lockedByParent?: boolean,
): AutonomousReviewPolicy | undefined {
  if (!parent && !child) return undefined;
  if (!lockedByParent) {
    if (!child) return parent;
    return {
      ...child,
      killSwitchActive: Boolean(parent?.killSwitchActive) || child.killSwitchActive,
    };
  }
  const enabled = Boolean(parent?.enabled) && Boolean(child?.enabled);
  const allowedReviewers =
    parent && child
      ? child.allowedReviewerAgentIds.filter((id) => parent.allowedReviewerAgentIds.includes(id))
      : (parent?.allowedReviewerAgentIds ?? child?.allowedReviewerAgentIds ?? []);
  const maxRiskAllowed: 'low' | 'medium' =
    parent?.maxRiskAllowed === 'low' || child?.maxRiskAllowed === 'low' ? 'low' : 'medium';
  return {
    enabled,
    allowedReviewerAgentIds: allowedReviewers,
    maxRiskAllowed,
    maxDailyExecutions: Math.min(
      parent?.maxDailyExecutions ?? Number.MAX_SAFE_INTEGER,
      child?.maxDailyExecutions ?? Number.MAX_SAFE_INTEGER,
    ),
    allowFinancialExecution: false,
    killSwitchActive: Boolean(parent?.killSwitchActive) || Boolean(child?.killSwitchActive),
  };
}

/**
 * Merges a parent project policy with a child subproject policy.
 * When `parent.lockedByParent` is true, the child can only tighten controls (more approvals,
 * more required roles, MFA on, shorter TTL) and can never weaken mandatory parent protections.
 */
export function mergeHierarchyPolicies(parent: ApprovalPolicy, child: ApprovalPolicy): ApprovalPolicy {
  if (!parent.lockedByParent) {
    return {
      ...child,
      autonomousReview: mergeAutonomousReview(parent.autonomousReview, child.autonomousReview, false),
    };
  }

  return {
    ...child,
    minApprovals: Math.max(parent.minApprovals, child.minApprovals),
    requiredRoles: Array.from(new Set([...parent.requiredRoles, ...child.requiredRoles])),
    requiredUserIds: Array.from(
      new Set([...(parent.requiredUserIds ?? []), ...(child.requiredUserIds ?? [])]),
    ),
    requireDistinctFromRequester: true,
    requireMfa: parent.requireMfa || child.requireMfa,
    allowDelegatedAuth: parent.allowDelegatedAuth && child.allowDelegatedAuth,
    autonomousReview: mergeAutonomousReview(parent.autonomousReview, child.autonomousReview, true),
    lockedByParent: true,
    ttlMinutes: Math.min(parent.ttlMinutes, child.ttlMinutes),
  };
}

/**
 * Resolves the effective policy across a root-to-leaf chain of project policies.
 */
export function resolvePolicyChain(chain: readonly ApprovalPolicy[]): ApprovalPolicy {
  if (chain.length === 0) {
    throw new Error('resolvePolicyChain requires at least one policy.');
  }
  let current = chain[0]!;
  for (let i = 1; i < chain.length; i += 1) {
    current = mergeHierarchyPolicies(current, chain[i]!);
  }
  return current;
}

export interface PolicyRelaxationViolation {
  code: string;
  message: string;
}

/**
 * Validates whether a proposed policy update on a subproject unlawfully weakens a locked parent policy.
 */
export function validateSubprojectPolicyChange(
  parentPolicy: ApprovalPolicy,
  proposed: Partial<ApprovalPolicy>,
): PolicyRelaxationViolation[] {
  if (!parentPolicy.lockedByParent) return [];
  const violations: PolicyRelaxationViolation[] = [];

  if (typeof proposed.minApprovals === 'number' && proposed.minApprovals < parentPolicy.minApprovals) {
    violations.push({
      code: 'HIERARCHY_MIN_APPROVALS_RELAXED',
      message: `El proyecto padre exige al menos ${parentPolicy.minApprovals} aprobaciones.`,
    });
  }
  if (proposed.requireMfa === false && parentPolicy.requireMfa) {
    violations.push({
      code: 'HIERARCHY_MFA_RELAXED',
      message: 'El proyecto padre exige MFA obligatorio y no puede desactivarse en mini-proyectos.',
    });
  }
  if (proposed.requiredRoles) {
    const missing = parentPolicy.requiredRoles.filter((r) => !proposed.requiredRoles?.includes(r));
    if (missing.length > 0) {
      violations.push({
        code: 'HIERARCHY_ROLES_RELAXED',
        message: `Faltan roles obligatorios del proyecto padre: ${missing.join(', ')}.`,
      });
    }
  }
  return violations;
}
