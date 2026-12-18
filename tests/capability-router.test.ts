import { describe, expect, it } from 'vitest';
import {
  ActionRegistry,
  CapabilityRouter,
  MemoryAgentStorage,
  probeDeviceCapabilities,
} from '../src/index';
import type { EngineState, RuntimeProbeEnv, WebLlmClientPort } from '../src/index';

interface DemoCtx {
  readonly label: string;
}

class MockWebLlmClient implements WebLlmClientPort {
  state: EngineState = 'idle';
  loadedModelId: string | null = null;
  initCalls = 0;
  generateCalls = 0;
  unloadCalls = 0;
  private deviceLostListeners = new Set<(reason: string) => void>();

  async init(modelId: string): Promise<void> {
    this.initCalls += 1;
    this.loadedModelId = modelId;
    this.state = 'ready';
  }

  async generateJson(): Promise<string> {
    this.generateCalls += 1;
    return '{"reply":"mock"}';
  }

  async unload(): Promise<void> {
    this.unloadCalls += 1;
    this.loadedModelId = null;
    this.state = 'unloaded';
  }

  async purgeCache(): Promise<number> {
    this.state = 'idle';
    return 0;
  }

  onDeviceLost(listener: (reason: string) => void): () => void {
    this.deviceLostListeners.add(listener);
    return () => this.deviceLostListeners.delete(listener);
  }

  dispose(): void {
    this.deviceLostListeners.clear();
  }
}

function makeRegistry() {
  const reg = new ActionRegistry<DemoCtx>('portable-demo', new MemoryAgentStorage());
  reg.register<{ name: string }, { greeting: string }>({
    id: 'demo.greet',
    mcpName: 'demo_greet',
    version: '1.0.0',
    title: 'Greet',
    description: 'Returns a local greeting.',
    risk: 'read',
    requiredScopes: [],
    reversible: false,
    requiresHumanApprovalByDefault: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: { name: { type: 'string', minLength: 1 } },
    },
    validate(raw) {
      const o = raw as Record<string, unknown>;
      if (!o || typeof o.name !== 'string' || o.name.length === 0) {
        return { ok: false, issues: [{ path: 'name', code: 'INVALID', message: 'name required' }] };
      }
      return { ok: true, value: { name: o.name } };
    },
    execute(input, ctx) {
      return {
        output: { greeting: `${ctx.label}: hola ${input.name}` },
        entityIds: [],
        summary: 'greeted',
      };
    },
  });
  return reg;
}

describe('CapabilityRouter Tier 1 deterministic fallback (0 GPU / 0 network)', () => {
  it('classifies devices without downloading anything', async () => {
    const desktopEnv: RuntimeProbeEnv = {
      navigator: {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        deviceMemory: 16,
        gpu: {
          requestAdapter: async () => ({
            info: { description: 'AMD Radeon RX 6600' },
            limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
          }),
        },
      },
    };
    const desktop = await probeDeviceCapabilities(desktopEnv);
    expect(desktop.recommendedTier).toBe('tier3-webgpu-full');
    expect(desktop.recommendedPresetId).toBe('qwen-1.5b-desktop');

    const mobileEnv: RuntimeProbeEnv = {
      navigator: {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile',
        deviceMemory: 6,
        gpu: {
          requestAdapter: async () => ({
            info: { description: 'Mali-G715' },
            limits: { maxBufferSize: 512 * 1024 * 1024 },
          }),
        },
      },
    };
    const mobile = await probeDeviceCapabilities(mobileEnv);
    expect(mobile.recommendedTier).toBe('tier2-webgpu-mobile');
    expect(mobile.recommendedPresetId).toBe('qwen-0.5b-mobile');

    const noGpu = await probeDeviceCapabilities({ navigator: { userAgent: 'Mozilla/5.0' } });
    expect(noGpu.hasWebGpu).toBe(false);
    expect(noGpu.recommendedTier).toBe('tier1-rules');
    expect(noGpu.recommendedPresetId).toBeNull();
  });

  it('runs Tier 1 deterministic intent offline with zero GPU init or model calls', async () => {
    const registry = makeRegistry();
    const mockClient = new MockWebLlmClient();
    const router = new CapabilityRouter<DemoCtx>({
      registry,
      systemPromptBuilder: (tools) => `sys ${tools}`,
      webLlmClient: mockClient,
      deterministicHandler: async ({ text, domainCtx, invokeAction }) => {
        const res = await invokeAction('demo.greet', { name: text }, 'direct');
        if (res.status !== 'ok') return { handled: false, reply: 'No se pudo saludar.' };
        const output = res.output as { greeting: string };
        return {
          handled: true,
          reply: output.greeting,
          actionId: res.audit.actionId,
          data: output,
          warnings: [`ctx=${domainCtx.label}`],
        };
      },
    });

    const caps = await router.probe();
    expect(caps.recommendedTier).toBe('tier1-rules');
    expect(router.getSnapshot().activeTier).toBe('tier1-rules');
    expect(mockClient.initCalls).toBe(0);

    const turn = await router.runIntent({ text: 'Ada' }, { label: 'offline' });
    expect(turn.ok).toBe(true);
    expect(turn.tierUsed).toBe('tier1-rules');
    expect(turn.actionId).toBe('demo.greet');
    expect(turn.reply).toBe('offline: hola Ada');
    expect(turn.repairRoundsUsed).toBe(0);
    expect(turn.warnings).toContain('ctx=offline');
    expect(mockClient.initCalls).toBe(0);
    expect(mockClient.generateCalls).toBe(0);

    // Even an explicit WebGPU preference degrades to Tier 1 before any opt-in.
    const degraded = await router.runIntent(
      { text: 'Grace', preferredTier: 'tier3-webgpu-full' },
      { label: 'offline' },
    );
    expect(degraded.ok).toBe(true);
    expect(degraded.tierUsed).toBe('tier1-rules');
    expect(mockClient.initCalls).toBe(0);
    expect(mockClient.generateCalls).toBe(0);

    router.dispose();
  });

  it('routes fast deterministic commands in Tier 1 before configured BYOK/GPU tiers', async () => {
    const registry = makeRegistry();
    const mockClient = new MockWebLlmClient();
    const router = new CapabilityRouter<DemoCtx>({
      registry,
      systemPromptBuilder: () => 'sys',
      webLlmClient: mockClient,
      isFastDeterministicCommand: (text) => /\breps?\b/i.test(text),
      deterministicHandler: async ({ text }) => ({
        handled: true,
        reply: `fast:${text}`,
      }),
    });

    const fast = await router.runIntent({ text: 'hice 8 reps' }, { label: 'offline' });
    expect(fast.ok).toBe(true);
    expect(fast.tierUsed).toBe('tier1-rules');
    expect(fast.reply).toBe('fast:hice 8 reps');
    expect(mockClient.initCalls).toBe(0);
    expect(mockClient.generateCalls).toBe(0);
    router.dispose();
  });
});
