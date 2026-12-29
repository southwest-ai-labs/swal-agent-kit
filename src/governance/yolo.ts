// @swal/agent-kit/governance — Portable YOLO Admin 6h session evaluator, red lines & 1-click undo planner.
// Aligned with SWAL ADR-017 (owner-only web activation, fixed 360m TTL, silent push, kill-switch, reverse undo).
import type { ChangeEnvelope } from './types';

export const YOLO_MAX_TTL_MINUTES = 360;

export type YoloSessionStatus =
  | 'activa'
  | 'detenida_kill_switch'
  | 'revertida'
  | 'vencida'
  | 'cerrada';

export type YoloActivationChannel = 'human_web_session' | 'bearer_token' | 'mcp_client';

export interface YoloAdminSession {
  sessionId: string;
  appId: string;
  workspaceId: string;
  grantedByUserId: string;
  grantedByRole: 'owner';
  startedAt: string;
  expiresAt: string;
  autoRenew: false;
  suppressPush: true;
  maxOps: number;
  usedOps: number;
  status: YoloSessionStatus;
  allowedToolPrefixes?: readonly string[];
  blockedTools?: readonly string[];
}

export interface YoloActivationInput {
  sessionId: string;
  appId: string;
  workspaceId: string;
  grantedByUserId: string;
  grantedByRole: string;
  authChannel: YoloActivationChannel;
  ttlMinutes?: number;
  maxOps?: number;
  allowedToolPrefixes?: readonly string[];
  blockedTools?: readonly string[];
  nowIso?: string;
}

export interface YoloActivationResult {
  ok: boolean;
  code:
    | 'OK_CREATED'
    | 'YOLO_REQUIRES_OWNER'
    | 'YOLO_REQUIRES_HUMAN_WEB_SESSION'
    | 'YOLO_INVALID_TTL'
    | 'YOLO_INVALID_MAX_OPS';
  message: string;
  session?: YoloAdminSession;
}

export interface YoloExecutionEnvelope
  extends Pick<ChangeEnvelope, 'workspaceId' | 'tool' | 'isPolicyChange' | 'isFinancialExecution'> {
  isTtlExtension?: boolean;
  isIrreversibleDelete?: boolean;
  isThirdPartyFinancial?: boolean;
}

export interface YoloCheckResult {
  allowed: boolean;
  suppressPush: boolean;
  code:
    | 'OK_YOLO_DIRECT'
    | 'YOLO_KILL_SWITCH_ACTIVE'
    | 'YOLO_SESSION_INACTIVE'
    | 'YOLO_SESSION_EXPIRED'
    | 'YOLO_QUOTA_EXCEEDED'
    | 'YOLO_WRONG_SCOPE'
    | 'YOLO_TOOL_BLOCKED'
    | 'YOLO_TOOL_OUT_OF_PREFIX'
    | 'YOLO_FORBIDS_TTL_EXTENSION'
    | 'YOLO_FORBIDS_POLICY_CHANGE'
    | 'YOLO_FORBIDS_IRREVERSIBLE_DELETE'
    | 'YOLO_FORBIDS_THIRD_PARTY_FINANCIAL';
  message: string;
}

export interface YoloSessionOperation {
  operationId: string;
  sessionId: string;
  seq: number;
  tool: string;
  entityType: string;
  entityId: string;
  beforeJson: string | null;
  afterJson: string | null;
  undoPayloadJson: string | null;
  executedAt: string;
  revertedAt?: string | null;
}

export interface YoloUndoStep {
  operationId: string;
  seq: number;
  tool: string;
  entityType: string;
  entityId: string;
  undoPayloadJson: string | null;
  beforeJson: string | null;
}

/**
 * Creates a validated YOLO Admin session with strict ADR-017 invariants:
 * - Only `owner` over `human_web_session` (never bearer token or MCP client).
 * - Fixed TTL capped at 360 minutes (6 hours), `autoRenew: false`, `suppressPush: true`.
 */
export function createYoloAdminSession(input: YoloActivationInput): YoloActivationResult {
  if (input.grantedByRole !== 'owner') {
    return {
      ok: false,
      code: 'YOLO_REQUIRES_OWNER',
      message: 'El Modo YOLO Admin solo puede ser activado por el rol owner.',
    };
  }
  if (input.authChannel !== 'human_web_session') {
    return {
      ok: false,
      code: 'YOLO_REQUIRES_HUMAN_WEB_SESSION',
      message: 'El Modo YOLO Admin requiere una sesión web humana; nunca un token bearer ni MCP.',
    };
  }
  const ttlMinutes = input.ttlMinutes ?? YOLO_MAX_TTL_MINUTES;
  if (!Number.isFinite(ttlMinutes) || ttlMinutes <= 0 || ttlMinutes > YOLO_MAX_TTL_MINUTES) {
    return {
      ok: false,
      code: 'YOLO_INVALID_TTL',
      message: `El TTL de una sesión YOLO debe estar entre 1 y ${YOLO_MAX_TTL_MINUTES} minutos.`,
    };
  }
  const maxOps = input.maxOps ?? 500;
  if (!Number.isInteger(maxOps) || maxOps <= 0) {
    return {
      ok: false,
      code: 'YOLO_INVALID_MAX_OPS',
      message: 'maxOps debe ser un entero positivo.',
    };
  }

  const startedAtMs = Date.parse(input.nowIso ?? new Date().toISOString());
  const startedAt = new Date(startedAtMs).toISOString();
  const expiresAt = new Date(startedAtMs + ttlMinutes * 60_000).toISOString();

  return {
    ok: true,
    code: 'OK_CREATED',
    message: 'Sesión YOLO Admin creada con TTL fijo y sin auto-renovación.',
    session: {
      sessionId: input.sessionId,
      appId: input.appId,
      workspaceId: input.workspaceId,
      grantedByUserId: input.grantedByUserId,
      grantedByRole: 'owner',
      startedAt,
      expiresAt,
      autoRenew: false,
      suppressPush: true,
      maxOps,
      usedOps: 0,
      status: 'activa',
      allowedToolPrefixes: input.allowedToolPrefixes,
      blockedTools: input.blockedTools,
    },
  };
}

/**
 * Evaluates whether a tool call can execute directly under an active YOLO Admin session.
 * Immutable red lines always block even during an active 6h YOLO session.
 */
export function evaluateYoloExecution(
  session: YoloAdminSession,
  envelope: YoloExecutionEnvelope,
  nowIso: string = new Date().toISOString(),
): YoloCheckResult {
  if (session.status === 'detenida_kill_switch') {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_KILL_SWITCH_ACTIVE',
      message: 'Sesión YOLO detenida por kill-switch.',
    };
  }
  if (session.status !== 'activa') {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_SESSION_INACTIVE',
      message: `La sesión YOLO no está activa (estado: ${session.status}).`,
    };
  }
  if (Date.parse(nowIso) > Date.parse(session.expiresAt)) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_SESSION_EXPIRED',
      message: 'La sesión YOLO de 6 horas expiró (sin auto-renovación).',
    };
  }
  if (session.usedOps >= session.maxOps) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_QUOTA_EXCEEDED',
      message: 'Se alcanzó el cupo máximo de operaciones de la sesión YOLO.',
    };
  }
  if (session.workspaceId !== envelope.workspaceId) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_WRONG_SCOPE',
      message: 'La operación pertenece a otro workspace/tenant.',
    };
  }
  if (envelope.isTtlExtension) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_FORBIDS_TTL_EXTENSION',
      message: 'Línea roja inmutable: una sesión YOLO nunca puede auto-extender su TTL.',
    };
  }
  if (envelope.isPolicyChange) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_FORBIDS_POLICY_CHANGE',
      message: 'Línea roja inmutable: YOLO no puede modificar roles ni políticas de seguridad (A5).',
    };
  }
  if (envelope.isIrreversibleDelete) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_FORBIDS_IRREVERSIBLE_DELETE',
      message: 'Línea roja inmutable: YOLO no permite borrados irreversibles de workspace o flota.',
    };
  }
  if (envelope.isThirdPartyFinancial || envelope.isFinancialExecution) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_FORBIDS_THIRD_PARTY_FINANCIAL',
      message: 'Línea roja inmutable: YOLO no permite pagos ni transferencias de dinero a terceros.',
    };
  }
  if (session.blockedTools?.includes(envelope.tool)) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_TOOL_BLOCKED',
      message: `La herramienta ${envelope.tool} está bloqueada explícitamente en esta sesión YOLO.`,
    };
  }
  if (
    session.allowedToolPrefixes &&
    session.allowedToolPrefixes.length > 0 &&
    !session.allowedToolPrefixes.some((prefix) => envelope.tool.startsWith(prefix))
  ) {
    return {
      allowed: false,
      suppressPush: true,
      code: 'YOLO_TOOL_OUT_OF_PREFIX',
      message: `La herramienta ${envelope.tool} está fuera de los prefijos autorizados en esta sesión YOLO.`,
    };
  }

  return {
    allowed: true,
    suppressPush: true,
    code: 'OK_YOLO_DIRECT',
    message: 'Permitido en Modo YOLO Admin (silencioso sin Push, con auditoría y undo obligatorio).',
  };
}

/**
 * Builds the 1-click reverse-order undo plan for all non-reverted operations in a YOLO session.
 */
export function buildYoloUndoPlan(operations: readonly YoloSessionOperation[]): YoloUndoStep[] {
  return operations
    .filter((op) => !op.revertedAt)
    .slice()
    .sort((a, b) => b.seq - a.seq)
    .map((op) => ({
      operationId: op.operationId,
      seq: op.seq,
      tool: op.tool,
      entityType: op.entityType,
      entityId: op.entityId,
      undoPayloadJson: op.undoPayloadJson,
      beforeJson: op.beforeJson,
    }));
}
