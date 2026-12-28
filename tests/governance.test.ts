import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  combineImpactAndPolicy,
  computeApprovalHash,
  computeAuditChainHash,
  evaluateApprovalQuorum,
  evaluateBootstrapGrant,
  maxGovernanceRisk,
  mergeHierarchyPolicies,
  parseAiImpactVerdict,
  resolvePolicyChain,
  validateSubprojectPolicyChange,
  type ApprovalPolicy,
  type ApprovalRequestDescriptor,
  type ApprovalVote,
  type BootstrapGrant,
  type ChangeEnvelope,
  type DeterministicImpactCheck,
} from '../src/governance';

function makePolicy(overrides: Partial<ApprovalPolicy> = {}): ApprovalPolicy {
  return {
    policyId: 'pol-root',
    projectId: 'proj-root',
    actionPattern: '*',
    minRisk: 'medium',
    minApprovals: 1,
    requiredRoles: ['productor'],
    requireDistinctFromRequester: true,
    requireMfa: false,
    allowDelegatedAuth: true,
    ttlMinutes: 60,
    ...overrides,
  };
}

function makeEnvelope(overrides: Partial<ChangeEnvelope> = {}): ChangeEnvelope {
  return {
    workspaceId: 'ws-1',
    tool: 'studio.projects.update',
    method: 'PATCH',
    path: '/api/projects/proj-1',
    body: { status: 'activo' },
    baseRisk: 'low',
    provenance: {
      origin: 'agent',
      actor: { agentId: 'agent-1', mcpClient: 'claude-desktop' },
      trigger: { kind: 'mcp_call', reason: 'Actualizar estado de proyecto' },
      accountableOwnerId: 'user-owner',
      projectId: 'proj-1',
    },
    ...overrides,
  };
}

function makeDeterministic(
  overrides: Partial<DeterministicImpactCheck> = {},
): DeterministicImpactCheck {
  return {
    blastRadius: 'low',
    affectedEntities: [{ kind: 'project', id: 'proj-1' }],
    affectedSubprojectIds: [],
    affectedTeamRoles: ['productor'],
    brokenInvariants: [],
    crossesParentBoundary: false,
    ...overrides,
  };
}

describe('@swal/agent-kit/governance — canonical & hashing', () => {
  it('serializa objetos con llaves ordenadas recursivamente y omite undefined', () => {
    const a = canonicalJson({ b: 2, a: { d: 4, c: 3, ignored: undefined }, list: [{ z: 1, a: 2 }] });
    const b = canonicalJson({ a: { c: 3, d: 4 }, list: [{ a: 2, z: 1 }], b: 2 });
    expect(a).toBe(b);
  });

  it('produce el mismo approvalHash sin importar el orden de las llaves del body', async () => {
    const hashA = await computeApprovalHash({
      tool: 'studio.royalties.update',
      method: 'POST',
      path: '/api/royalties',
      body: { splits: [{ pct: 50, userId: 'u1' }], projectId: 'p1' },
      operationKey: 'op-123',
    });
    const hashB = await computeApprovalHash({
      tool: 'studio.royalties.update',
      method: 'POST',
      path: '/api/royalties',
      body: { projectId: 'p1', splits: [{ userId: 'u1', pct: 50 }] },
      operationKey: 'op-123',
    });
    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
  });

  it('encadena hashes de auditoría de forma sensible a cualquier manipulación', async () => {
    const entry = {
      id: 'chg-1',
      workspaceId: 'ws-1',
      projectId: 'proj-1',
      origin: 'agent' as const,
      actorId: 'agent-1',
      triggerKind: 'mcp_call' as const,
      triggerReason: 'Alta de clip',
      accountableOwnerId: 'user-owner',
      action: 'studio.clips.create',
      entityKind: 'clip',
      entityId: 'clip-1',
      createdAt: '2026-12-28T10:00:00.000Z',
    };
    const h1 = await computeAuditChainHash('GENESIS', entry);
    const h2 = await computeAuditChainHash('GENESIS', { ...entry, triggerReason: 'Alterado' });
    expect(h1).not.toBe(h2);
  });
});

describe('@swal/agent-kit/governance — herencia jerárquica de políticas', () => {
  it('impide relajar controles cuando el proyecto padre tiene lockedByParent=true', () => {
    const parent = makePolicy({
      minApprovals: 2,
      requiredRoles: ['owner', 'finanzas'],
      requireMfa: true,
      allowDelegatedAuth: false,
      lockedByParent: true,
      ttlMinutes: 30,
      autonomousReview: {
        enabled: true,
        allowedReviewerAgentIds: ['qa-1', 'qa-2'],
        maxRiskAllowed: 'low',
        maxDailyExecutions: 10,
        allowFinancialExecution: false,
        killSwitchActive: false,
      },
    });
    const child = makePolicy({
      policyId: 'pol-child',
      projectId: 'proj-child',
      minApprovals: 1,
      requiredRoles: ['editor'],
      requireMfa: false,
      allowDelegatedAuth: true,
      ttlMinutes: 120,
      autonomousReview: {
        enabled: true,
        allowedReviewerAgentIds: ['qa-2', 'qa-rogue'],
        maxRiskAllowed: 'medium',
        maxDailyExecutions: 50,
        allowFinancialExecution: false,
        killSwitchActive: false,
      },
    });

    const merged = mergeHierarchyPolicies(parent, child);
    expect(merged.minApprovals).toBe(2);
    expect(merged.requiredRoles).toEqual(['owner', 'finanzas', 'editor']);
    expect(merged.requireMfa).toBe(true);
    expect(merged.allowDelegatedAuth).toBe(false);
    expect(merged.ttlMinutes).toBe(30);
    expect(merged.autonomousReview?.allowedReviewerAgentIds).toEqual(['qa-2']);
    expect(merged.autonomousReview?.maxRiskAllowed).toBe('low');
    expect(merged.autonomousReview?.maxDailyExecutions).toBe(10);

    const violations = validateSubprojectPolicyChange(parent, {
      minApprovals: 1,
      requireMfa: false,
      requiredRoles: ['owner'],
    });
    expect(violations.map((v) => v.code)).toEqual([
      'HIERARCHY_MIN_APPROVALS_RELAXED',
      'HIERARCHY_MFA_RELAXED',
      'HIERARCHY_ROLES_RELAXED',
    ]);
  });

  it('resuelve cadenas raíz-hoja y propaga killSwitchActive del padre', () => {
    const root = makePolicy({
      lockedByParent: false,
      autonomousReview: {
        enabled: true,
        allowedReviewerAgentIds: ['qa-1'],
        maxRiskAllowed: 'medium',
        maxDailyExecutions: 20,
        allowFinancialExecution: false,
        killSwitchActive: true,
      },
    });
    const leaf = makePolicy({
      policyId: 'pol-leaf',
      projectId: 'proj-leaf',
      autonomousReview: {
        enabled: true,
        allowedReviewerAgentIds: ['qa-1'],
        maxRiskAllowed: 'medium',
        maxDailyExecutions: 20,
        allowFinancialExecution: false,
        killSwitchActive: false,
      },
    });
    const resolved = resolvePolicyChain([root, leaf]);
    expect(resolved.autonomousReview?.killSwitchActive).toBe(true);
  });
});

describe('@swal/agent-kit/governance — evaluación de quórum M-de-N', () => {
  const baseRequest: ApprovalRequestDescriptor = {
    id: 'apr-1',
    requestedByUserId: 'user-req',
    requestedByAgentId: 'agent-creator',
    requiredApprovals: 2,
    requiredRoles: ['productor', 'finanzas'],
    requireMfa: true,
    expiresAt: '2026-12-28T12:00:00.000Z',
    riskLevel: 'high',
  };

  it('falla cerrado si la solicitud ya venció', () => {
    const res = evaluateApprovalQuorum(baseRequest, [], undefined, '2026-12-28T12:00:01.000Z');
    expect(res.status).toBe('vencida');
    expect(res.approvedCount).toBe(0);
  });

  it('ignora auto-aprobación humana y votos sin MFA, y aprueba al cumplir quórum y roles', () => {
    const votes: ApprovalVote[] = [
      {
        id: 'v1',
        approvalId: 'apr-1',
        voterType: 'human',
        voterId: 'user-req',
        voterRole: 'productor',
        decision: 'aprobar',
        mfaVerified: true,
        votedAt: '2026-12-28T11:05:00.000Z',
      },
      {
        id: 'v2',
        approvalId: 'apr-1',
        voterType: 'human',
        voterId: 'user-prod',
        voterRole: 'productor',
        decision: 'aprobar',
        mfaVerified: false,
        votedAt: '2026-12-28T11:06:00.000Z',
      },
      {
        id: 'v3',
        approvalId: 'apr-1',
        voterType: 'human',
        voterId: 'user-prod',
        voterRole: 'productor',
        decision: 'aprobar',
        mfaVerified: true,
        votedAt: '2026-12-28T11:07:00.000Z',
      },
      {
        id: 'v4',
        approvalId: 'apr-1',
        voterType: 'human',
        voterId: 'user-fin',
        voterRole: 'finanzas',
        decision: 'aprobar',
        mfaVerified: true,
        votedAt: '2026-12-28T11:08:00.000Z',
      },
    ];

    const res = evaluateApprovalQuorum(baseRequest, votes, undefined, '2026-12-28T11:10:00.000Z');
    expect(res.status).toBe('aprobada');
    expect(res.approvedCount).toBe(2);
    expect(res.missingRoles).toEqual([]);
    expect(res.ignoredVotes).toEqual([
      { voteId: 'v1', reason: 'SELF_APPROVAL_FORBIDDEN' },
      { voteId: 'v2', reason: 'MFA_REQUIRED' },
    ]);
  });

  it('permite aprobación de Agente Revisor QA distinto en proyectos autónomos y bloquea auto-aprobación o dinero', () => {
    const autoPolicy = {
      autonomousReview: {
        enabled: true,
        allowedReviewerAgentIds: ['agent-qa'],
        maxRiskAllowed: 'medium' as const,
        maxDailyExecutions: 25,
        allowFinancialExecution: false as const,
        killSwitchActive: false,
      },
    };
    const clipReq: ApprovalRequestDescriptor = {
      id: 'apr-clip',
      requestedByAgentId: 'agent-clipper',
      requiredApprovals: 1,
      requiredRoles: ['qa_agent'],
      requireMfa: false,
      expiresAt: '2026-12-28T12:00:00.000Z',
      riskLevel: 'medium',
    };

    const selfAndQaVotes: ApprovalVote[] = [
      {
        id: 'va1',
        approvalId: 'apr-clip',
        voterType: 'agent',
        voterId: 'agent-clipper',
        voterRole: 'qa_agent',
        decision: 'aprobar',
        mfaVerified: false,
        votedAt: '2026-12-28T11:01:00.000Z',
      },
      {
        id: 'va2',
        approvalId: 'apr-clip',
        voterType: 'agent',
        voterId: 'agent-qa',
        voterRole: 'qa_agent',
        decision: 'aprobar',
        mfaVerified: false,
        votedAt: '2026-12-28T11:02:00.000Z',
      },
    ];

    const ok = evaluateApprovalQuorum(clipReq, selfAndQaVotes, autoPolicy, '2026-12-28T11:05:00.000Z');
    expect(ok.status).toBe('aprobada');
    expect(ok.ignoredVotes).toEqual([{ voteId: 'va1', reason: 'AGENT_SELF_APPROVAL_FORBIDDEN' }]);

    const blockedMoney = evaluateApprovalQuorum(
      { ...clipReq, isFinancialExecution: true },
      [selfAndQaVotes[1]!],
      autoPolicy,
      '2026-12-28T11:05:00.000Z',
    );
    expect(blockedMoney.status).toBe('pendiente');
    expect(blockedMoney.ignoredVotes).toEqual([{ voteId: 'va2', reason: 'AGENT_REVIEW_NOT_PERMITTED' }]);
  });

  it('cierra inmediatamente como rechazada ante un voto de rechazo válido', () => {
    const res = evaluateApprovalQuorum(
      baseRequest,
      [
        {
          id: 'vr1',
          approvalId: 'apr-1',
          voterType: 'human',
          voterId: 'user-fin',
          voterRole: 'finanzas',
          decision: 'rechazar',
          reason: 'Descuadra el presupuesto',
          mfaVerified: true,
          votedAt: '2026-12-28T11:05:00.000Z',
        },
      ],
      undefined,
      '2026-12-28T11:06:00.000Z',
    );
    expect(res.status).toBe('rechazada');
    expect(res.rejectedBy).toBe('human:user-fin');
  });
});

describe('@swal/agent-kit/governance — Bootstrap 1-clic (draftOnly)', () => {
  const grant: BootstrapGrant = {
    sessionId: 'boot-1',
    workspaceId: 'ws-1',
    projectId: 'proj-1',
    grantedByUserId: 'admin-1',
    agentTokenId: 'agent-1',
    draftOnly: true,
    allowPublish: false,
    allowFinancialExecution: false,
    allowDelete: false,
    maxOps: 50,
    usedOps: 10,
    expiresAt: '2026-12-28T14:00:00.000Z',
    status: 'activa',
  };

  it('permite acciones en borrador dentro de alcance, vigencia y cuota', () => {
    const res = evaluateBootstrapGrant(grant, makeEnvelope(), '2026-12-28T12:00:00.000Z');
    expect(res.allowed).toBe(true);
    expect(res.code).toBe('OK_DRAFT_ONLY');
  });

  it('bloquea políticas, finanzas, borrados, publicación, cuota agotada y alcance incorrecto', () => {
    expect(
      evaluateBootstrapGrant(grant, makeEnvelope({ isPolicyChange: true }), '2026-12-28T12:00:00.000Z').code,
    ).toBe('BOOTSTRAP_FORBIDS_POLICY_CHANGE');
    expect(
      evaluateBootstrapGrant(grant, makeEnvelope({ isFinancialExecution: true }), '2026-12-28T12:00:00.000Z').code,
    ).toBe('BOOTSTRAP_FORBIDS_FINANCIAL_EXECUTION');
    expect(
      evaluateBootstrapGrant(grant, makeEnvelope({ isDestructive: true }), '2026-12-28T12:00:00.000Z').code,
    ).toBe('BOOTSTRAP_FORBIDS_DELETE');
    expect(
      evaluateBootstrapGrant(grant, makeEnvelope({ isPublishAction: true }), '2026-12-28T12:00:00.000Z').code,
    ).toBe('BOOTSTRAP_FORBIDS_PUBLISH');
    expect(
      evaluateBootstrapGrant({ ...grant, usedOps: 50 }, makeEnvelope(), '2026-12-28T12:00:00.000Z').code,
    ).toBe('GRANT_QUOTA_EXCEEDED');
    expect(
      evaluateBootstrapGrant(grant, makeEnvelope(), '2026-12-28T15:00:00.000Z').code,
    ).toBe('GRANT_EXPIRED');
    expect(
      evaluateBootstrapGrant(grant, makeEnvelope({ workspaceId: 'ws-otro' }), '2026-12-28T12:00:00.000Z').code,
    ).toBe('GRANT_WRONG_SCOPE');
  });
});

describe('@swal/agent-kit/governance — combinador híbrido de impacto', () => {
  it('valida estrictamente el JSON del veredicto IA y rechaza entradas inválidas', () => {
    expect(parseAiImpactVerdict(null)).toBeNull();
    expect(parseAiImpactVerdict({ negativeProcessImpact: true, confidence: 1.5, recommendedRisk: 'high', plainSummary: 'x' })).toBeNull();

    const parsed = parseAiImpactVerdict({
      modelId: 'gemini-2.5-flash',
      negativeProcessImpact: true,
      confidence: 0.85,
      recommendedRisk: 'high',
      affectedTeams: ['edicion', ''],
      plainSummary: 'Retrasa entregas del patrocinador principal.',
      negativeEffects: ['Incumple fecha de publicación'],
      mitigations: ['Reasignar editor'],
      recommendedExtraRoles: ['finanzas'],
    });
    expect(parsed?.negativeProcessImpact).toBe(true);
    expect(parsed?.affectedTeams).toEqual(['edicion']);
    expect(maxGovernanceRisk('low', 'high', 'medium')).toBe('high');
  });

  it('mantiene la regla de no degradación: la IA nunca puede anular un bloqueo determinista', () => {
    const det = makeDeterministic({
      blastRadius: 'critical',
      brokenInvariants: [{ code: 'ROYALTY_SUM_INVALID', severity: 'block', message: 'La suma de regalías supera 100%.' }],
    });
    const aiBenign = parseAiImpactVerdict({
      negativeProcessImpact: false,
      confidence: 0.99,
      recommendedRisk: 'low',
      plainSummary: 'Parece seguro.',
    })!;

    const report = combineImpactAndPolicy(makeEnvelope(), det, makePolicy(), aiBenign);
    expect(report.blocked).toBe(true);
    expect(report.route).toBe('blocked');
    expect(report.finalRisk).toBe('critical');
    expect(report.requiredApprovals).toBeGreaterThanOrEqual(2);
    expect(report.requireMfa).toBe(true);
  });

  it('escala quórum y roles si la IA detecta impacto negativo con confianza >= 0.65 y falla cerrado en fallback', () => {
    const aiNegative = parseAiImpactVerdict({
      negativeProcessImpact: true,
      confidence: 0.8,
      recommendedRisk: 'high',
      plainSummary: 'Afecta entregas de 3 mini-proyectos de clippers.',
      recommendedExtraRoles: ['direccion_creativa'],
    })!;

    const report = combineImpactAndPolicy(
      makeEnvelope(),
      makeDeterministic({ crossesParentBoundary: true, parentProjectId: 'proj-parent' }),
      makePolicy(),
      aiNegative,
    );
    expect(report.blocked).toBe(false);
    expect(report.route).toBe('human_approval');
    expect(report.requiredApprovals).toBe(2);
    expect(report.requiredRoles).toContain('direccion_creativa');
    expect(report.escalatedToParentProjectId).toBe('proj-parent');

    const fallbackReport = combineImpactAndPolicy(
      makeEnvelope(),
      makeDeterministic(),
      makePolicy({ allowDelegatedAuth: true }),
      undefined,
      'AI_TIMEOUT',
    );
    expect(fallbackReport.route).toBe('human_approval');
    expect(fallbackReport.requiredApprovals).toBeGreaterThanOrEqual(1);
  });
});
