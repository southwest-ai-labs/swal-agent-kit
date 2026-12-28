// @swal/agent-kit/governance — 1-click Admin Bootstrap grant validator (strictly draft-only).
import type { BootstrapGrant, ChangeEnvelope } from './types';

export interface BootstrapCheckResult {
  allowed: boolean;
  code:
    | 'OK_DRAFT_ONLY'
    | 'GRANT_INACTIVE'
    | 'GRANT_EXPIRED'
    | 'GRANT_QUOTA_EXCEEDED'
    | 'GRANT_WRONG_SCOPE'
    | 'BOOTSTRAP_FORBIDS_POLICY_CHANGE'
    | 'BOOTSTRAP_FORBIDS_FINANCIAL_EXECUTION'
    | 'BOOTSTRAP_FORBIDS_DELETE'
    | 'BOOTSTRAP_FORBIDS_PUBLISH';
  message: string;
}

/**
 * Validates whether a tool invocation can proceed under a 1-click Admin Bootstrap grant.
 * Every allowed call MUST be persisted in draft/pending-review state under `grant.sessionId`.
 */
export function evaluateBootstrapGrant(
  grant: BootstrapGrant,
  envelope: Pick<
    ChangeEnvelope,
    'workspaceId' | 'provenance' | 'isPolicyChange' | 'isFinancialExecution' | 'isDestructive' | 'isPublishAction'
  >,
  nowIso: string = new Date().toISOString(),
): BootstrapCheckResult {
  if (grant.status !== 'activa') {
    return { allowed: false, code: 'GRANT_INACTIVE', message: 'La sesión Bootstrap ya no está activa.' };
  }
  if (Date.parse(nowIso) > Date.parse(grant.expiresAt)) {
    return { allowed: false, code: 'GRANT_EXPIRED', message: 'La sesión Bootstrap ha caducado.' };
  }
  if (grant.usedOps >= grant.maxOps) {
    return { allowed: false, code: 'GRANT_QUOTA_EXCEEDED', message: 'Se alcanzó el límite de operaciones de la sesión Bootstrap.' };
  }
  if (
    grant.workspaceId !== envelope.workspaceId ||
    (grant.projectId !== null && envelope.provenance.projectId && grant.projectId !== envelope.provenance.projectId) ||
    (envelope.provenance.actor.agentId && grant.agentTokenId !== envelope.provenance.actor.agentId)
  ) {
    return { allowed: false, code: 'GRANT_WRONG_SCOPE', message: 'La acción está fuera del alcance de esta sesión Bootstrap.' };
  }
  if (envelope.isPolicyChange) {
    return {
      allowed: false,
      code: 'BOOTSTRAP_FORBIDS_POLICY_CHANGE',
      message: 'Bootstrap nunca puede modificar políticas de aprobación ni permisos (A5).',
    };
  }
  if (envelope.isFinancialExecution) {
    return {
      allowed: false,
      code: 'BOOTSTRAP_FORBIDS_FINANCIAL_EXECUTION',
      message: 'Bootstrap no permite pagos ni movimientos financieros.',
    };
  }
  if (envelope.isDestructive) {
    return {
      allowed: false,
      code: 'BOOTSTRAP_FORBIDS_DELETE',
      message: 'Bootstrap no permite borrar ni archivar registros existentes.',
    };
  }
  if (envelope.isPublishAction) {
    return {
      allowed: false,
      code: 'BOOTSTRAP_FORBIDS_PUBLISH',
      message: 'Bootstrap solo crea borradores; no puede publicar contenido en vivo.',
    };
  }

  return {
    allowed: true,
    code: 'OK_DRAFT_ONLY',
    message: 'Permitido únicamente en estado borrador pendiente de revisión en lote.',
  };
}
