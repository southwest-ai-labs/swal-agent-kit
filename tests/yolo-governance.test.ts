import { describe, expect, it } from 'vitest';
import {
  YOLO_MAX_TTL_MINUTES,
  buildYoloUndoPlan,
  createYoloAdminSession,
  evaluateYoloExecution,
  type YoloSessionOperation,
} from '../src/governance/index';

describe('@swal/agent-kit/governance — YOLO Admin 6h', () => {
  const baseNow = '2026-12-28T20:00:00.000Z';

  it('creates a valid 6h owner session over human_web_session only', () => {
    const res = createYoloAdminSession({
      sessionId: 'yolo_01',
      appId: 'gara-g',
      workspaceId: 'ws_moto_cali',
      grantedByUserId: 'usr_owner',
      grantedByRole: 'owner',
      authChannel: 'human_web_session',
      allowedToolPrefixes: ['garag_'],
      nowIso: baseNow,
    });

    expect(res.ok).toBe(true);
    expect(res.code).toBe('OK_CREATED');
    expect(res.session?.autoRenew).toBe(false);
    expect(res.session?.suppressPush).toBe(true);
    expect(res.session?.expiresAt).toBe('2026-12-29T02:00:00.000Z');
  });

  it('rejects non-owner roles, bearer tokens, and TTL above 360 minutes', () => {
    expect(
      createYoloAdminSession({
        sessionId: 'y1',
        appId: 'gara-g',
        workspaceId: 'ws1',
        grantedByUserId: 'u1',
        grantedByRole: 'operator',
        authChannel: 'human_web_session',
      }).code,
    ).toBe('YOLO_REQUIRES_OWNER');

    expect(
      createYoloAdminSession({
        sessionId: 'y2',
        appId: 'gara-g',
        workspaceId: 'ws1',
        grantedByUserId: 'u1',
        grantedByRole: 'owner',
        authChannel: 'bearer_token',
      }).code,
    ).toBe('YOLO_REQUIRES_HUMAN_WEB_SESSION');

    expect(
      createYoloAdminSession({
        sessionId: 'y3',
        appId: 'gara-g',
        workspaceId: 'ws1',
        grantedByUserId: 'u1',
        grantedByRole: 'owner',
        authChannel: 'human_web_session',
        ttlMinutes: YOLO_MAX_TTL_MINUTES + 1,
      }).code,
    ).toBe('YOLO_INVALID_TTL');
  });

  it('allows scoped operational tool calls and enforces all immutable red lines', () => {
    const { session } = createYoloAdminSession({
      sessionId: 'yolo_02',
      appId: 'gara-g',
      workspaceId: 'ws_moto_cali',
      grantedByUserId: 'usr_owner',
      grantedByRole: 'owner',
      authChannel: 'human_web_session',
      allowedToolPrefixes: ['garag_'],
      nowIso: baseNow,
    });
    if (!session) throw new Error('Expected session');

    const ok = evaluateYoloExecution(
      session,
      { workspaceId: 'ws_moto_cali', tool: 'garag_assembly_update_step' },
      '2026-12-28T21:00:00.000Z',
    );
    expect(ok.allowed).toBe(true);
    expect(ok.suppressPush).toBe(true);
    expect(ok.code).toBe('OK_YOLO_DIRECT');

    expect(
      evaluateYoloExecution(
        session,
        { workspaceId: 'ws_moto_cali', tool: 'garag_yolo_extend', isTtlExtension: true },
        '2026-12-28T21:00:00.000Z',
      ).code,
    ).toBe('YOLO_FORBIDS_TTL_EXTENSION');

    expect(
      evaluateYoloExecution(
        session,
        { workspaceId: 'ws_moto_cali', tool: 'garag_role_update', isPolicyChange: true },
        '2026-12-28T21:00:00.000Z',
      ).code,
    ).toBe('YOLO_FORBIDS_POLICY_CHANGE');

    expect(
      evaluateYoloExecution(
        session,
        { workspaceId: 'ws_moto_cali', tool: 'garag_workspace_purge', isIrreversibleDelete: true },
        '2026-12-28T21:00:00.000Z',
      ).code,
    ).toBe('YOLO_FORBIDS_IRREVERSIBLE_DELETE');

    expect(
      evaluateYoloExecution(
        session,
        { workspaceId: 'ws_moto_cali', tool: 'garag_payout_send', isThirdPartyFinancial: true },
        '2026-12-28T21:00:00.000Z',
      ).code,
    ).toBe('YOLO_FORBIDS_THIRD_PARTY_FINANCIAL');

    expect(
      evaluateYoloExecution(
        session,
        { workspaceId: 'ws_moto_cali', tool: 'garag_assembly_update_step' },
        '2026-12-29T02:00:01.000Z',
      ).code,
    ).toBe('YOLO_SESSION_EXPIRED');

    expect(
      evaluateYoloExecution(
        { ...session, status: 'detenida_kill_switch' },
        { workspaceId: 'ws_moto_cali', tool: 'garag_assembly_update_step' },
        '2026-12-28T21:00:00.000Z',
      ).code,
    ).toBe('YOLO_KILL_SWITCH_ACTIVE');
  });

  it('builds a reverse-order 1-click undo plan skipping already reverted operations', () => {
    const ops: YoloSessionOperation[] = [
      {
        operationId: 'op1',
        sessionId: 'yolo_02',
        seq: 1,
        tool: 'garag_vehicle_update',
        entityType: 'vehicle',
        entityId: 'akt-110',
        beforeJson: '{"odometer":12000}',
        afterJson: '{"odometer":12100}',
        undoPayloadJson: '{"odometer":12000}',
        executedAt: '2026-12-28T20:05:00.000Z',
      },
      {
        operationId: 'op2',
        sessionId: 'yolo_02',
        seq: 2,
        tool: 'garag_assembly_step_done',
        entityType: 'assembly_step',
        entityId: 'fork-seal-26-37-10.5',
        beforeJson: '{"done":false}',
        afterJson: '{"done":true}',
        undoPayloadJson: '{"done":false}',
        executedAt: '2026-12-28T20:06:00.000Z',
      },
      {
        operationId: 'op3',
        sessionId: 'yolo_02',
        seq: 3,
        tool: 'garag_note_add',
        entityType: 'note',
        entityId: 'n1',
        beforeJson: null,
        afterJson: '{"text":"test"}',
        undoPayloadJson: '{"delete":true}',
        executedAt: '2026-12-28T20:07:00.000Z',
        revertedAt: '2026-12-28T20:08:00.000Z',
      },
    ];

    const plan = buildYoloUndoPlan(ops);
    expect(plan.map((s) => s.operationId)).toEqual(['op2', 'op1']);
    expect(plan[0]?.undoPayloadJson).toBe('{"done":false}');
  });
});
