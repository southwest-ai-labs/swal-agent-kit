// @swal/agent-kit/runtime — 5-Tier CapabilityRouter (Mesh -> BYOK/OpenCode Go -> WebGPU Full/Mobile -> Built-in -> Rules) + GpuLease
import type { ActionRegistry } from '../registry';
import { isPlainObject } from '../safety';
import type { ValidationIssue } from '../types';
import { GpuLeaseManager } from './gpu-lease';
import { DEFAULT_MODEL_PRESETS, findPreset, probeDeviceCapabilities } from './presets';
import type { ByokProviderPort, ProviderTaskKind } from './providers/types';
import type {
  AgentTurnRequest,
  AgentTurnResult,
  DeterministicIntentHandler,
  DeviceCapabilities,
  MeshOffloadPort,
  ModelPreset,
  RuntimeProbeEnv,
  RuntimeSnapshot,
  RuntimeTier,
  StructuredModelResponse,
  WebLlmClientPort,
} from './types';
import { WebLlmWorkerClient } from './webllm-client';
import { isDeviceLostError } from './worker-protocol';

export interface CapabilityRouterOptions<TContext> {
  registry: ActionRegistry<TContext>;
  systemPromptBuilder: (toolsJson: string) => string;
  deterministicHandler: DeterministicIntentHandler<TContext>;
  /** Optional predicate: if true, executes Tier 1 deterministic first (0 ms, 0 tokens) before hitting BYOK/GPU */
  isFastDeterministicCommand?: (text: string) => boolean;
  webLlmClient?: WebLlmClientPort;
  meshPort?: MeshOffloadPort | null;
  byokProvider?: ByokProviderPort | null;
  gpuLease?: GpuLeaseManager;
  presets?: readonly ModelPreset[];
  probeEnv?: RuntimeProbeEnv;
  maxRepairRounds?: number;
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function parseStructuredModelOutput(rawText: string): StructuredModelResponse | null {
  try {
    const parsed = JSON.parse(extractJsonObject(rawText));
    if (!isPlainObject(parsed)) return null;

    const reply =
      typeof parsed.reply === 'string' && parsed.reply.trim().length > 0
        ? parsed.reply.trim()
        : 'Propuesta lista para revisar.';

    if (parsed.toolCall === undefined || parsed.toolCall === null) {
      return { reply };
    }

    if (
      !isPlainObject(parsed.toolCall) ||
      typeof parsed.toolCall.action !== 'string' ||
      !isPlainObject(parsed.toolCall.arguments)
    ) {
      return null;
    }

    return {
      reply,
      toolCall: {
        action: parsed.toolCall.action,
        arguments: parsed.toolCall.arguments,
      },
    };
  } catch {
    return null;
  }
}

function formatIssuesForModel(issues: ValidationIssue[]): string {
  return [
    'Tu llamada de herramienta falló la validación. Corrige ÚNICAMENTE los parámetros y responde en JSON válido con el mismo formato {"reply": "...", "toolCall": {"action": "...", "arguments": {...}}}:',
    ...issues.map(
      (i) =>
        `- [${i.code}] ${i.path}: ${i.message}${
          i.suggestions?.length ? ` (sugerencias: ${i.suggestions.join(', ')})` : ''
        }`,
    ),
  ].join('\n');
}

export class CapabilityRouter<TContext> {
  private readonly registry: ActionRegistry<TContext>;
  private readonly systemPromptBuilder: (toolsJson: string) => string;
  private readonly deterministicHandler: DeterministicIntentHandler<TContext>;
  private readonly isFastDeterministicCommand?: (text: string) => boolean;
  private readonly webLlm: WebLlmClientPort;
  private readonly gpuLease: GpuLeaseManager;
  private readonly presets: readonly ModelPreset[];
  private readonly probeEnv?: RuntimeProbeEnv;
  private readonly maxRepairRounds: number;
  private meshPort: MeshOffloadPort | null;
  private byokProvider: ByokProviderPort | null;
  private listeners = new Set<(snap: RuntimeSnapshot) => void>();
  private activeDownloadAbort: AbortController | null = null;
  private unsubDeviceLost: (() => void) | null = null;
  private unsubGpuLease: (() => void) | null = null;

  private snapshot: RuntimeSnapshot = {
    state: 'idle',
    activeTier: 'tier1-rules',
    capabilities: null,
    selectedPresetId: null,
    loadedPresetId: null,
    downloadProgress: null,
    gpuOptIn: false,
    meshEnabled: false,
    byokEnabled: false,
    byokLabel: null,
    lastError: null,
  };

  constructor(opts: CapabilityRouterOptions<TContext>) {
    this.registry = opts.registry;
    this.systemPromptBuilder = opts.systemPromptBuilder;
    this.deterministicHandler = opts.deterministicHandler;
    this.isFastDeterministicCommand = opts.isFastDeterministicCommand;
    this.webLlm = opts.webLlmClient ?? new WebLlmWorkerClient();
    this.gpuLease = opts.gpuLease ?? new GpuLeaseManager();
    this.meshPort = opts.meshPort ?? null;
    this.byokProvider = opts.byokProvider ?? null;
    this.presets = opts.presets ?? DEFAULT_MODEL_PRESETS;
    this.probeEnv = opts.probeEnv;
    this.maxRepairRounds = opts.maxRepairRounds ?? 1;

    if (this.byokProvider?.isConfigured()) {
      this.snapshot.byokEnabled = true;
      this.snapshot.byokLabel = this.byokProvider.label;
      this.snapshot.activeTier = 'tier05-byok-provider';
    }

    this.unsubGpuLease = this.gpuLease.register('webllm', async () => {
      if (this.webLlm.state === 'ready' || this.webLlm.state === 'generating') {
        await this.webLlm.unload();
        this.patchSnapshot({
          state: 'unloaded',
          loadedPresetId: null,
          activeTier: this.computeFallbackTier(),
        });
      }
    });

    this.unsubDeviceLost = this.webLlm.onDeviceLost((reason) => {
      this.patchSnapshot({
        state: 'error',
        activeTier: this.computeFallbackTier(),
        loadedPresetId: null,
        lastError: `WebGPU device-lost: ${reason}. Degradado automáticamente.`,
      });
    });
  }

  getGpuLease(): GpuLeaseManager {
    return this.gpuLease;
  }

  getSnapshot(): RuntimeSnapshot {
    return { ...this.snapshot };
  }

  getPresets(): readonly ModelPreset[] {
    return this.presets;
  }

  subscribe(listener: (snap: RuntimeSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  setMeshPort(port: MeshOffloadPort | null, enabled = Boolean(port)): void {
    this.meshPort = port;
    this.patchSnapshot({
      meshEnabled: Boolean(port) && enabled,
      activeTier:
        Boolean(port) && enabled
          ? 'tier0-mesh-offload'
          : this.computeFallbackTier(),
    });
  }

  setByokProvider(provider: ByokProviderPort | null): void {
    this.byokProvider = provider;
    const configured = Boolean(provider && provider.isConfigured());
    this.patchSnapshot({
      byokEnabled: configured,
      byokLabel: configured && provider ? provider.label : null,
      activeTier: this.computePreferredActiveTier(),
    });
  }

  async probe(now?: string): Promise<DeviceCapabilities> {
    this.patchSnapshot({ state: 'probing', lastError: null });
    const hasMeshPeer = this.meshPort ? await this.meshPort.isAvailable() : false;
    const caps = await probeDeviceCapabilities(this.probeEnv, {
      hasMeshPeer,
      presets: this.presets,
      now,
    });

    const selectedPresetId = this.snapshot.selectedPresetId ?? caps.recommendedPresetId;

    this.patchSnapshot({
      state: this.snapshot.loadedPresetId ? 'ready' : 'idle',
      capabilities: caps,
      selectedPresetId,
      activeTier: this.computePreferredActiveTier(hasMeshPeer, caps),
    });
    return caps;
  }

  async enableLocalGpu(presetId?: string): Promise<RuntimeSnapshot> {
    const caps = this.snapshot.capabilities ?? (await this.probe());
    if (!caps.hasWebGpu) {
      const msg = 'Este navegador/dispositivo no expone un adaptador WebGPU utilizable.';
      this.patchSnapshot({ state: 'idle', activeTier: this.computeFallbackTier(), lastError: msg });
      throw new Error(msg);
    }

    const targetId = presetId ?? this.snapshot.selectedPresetId ?? caps.recommendedPresetId;
    const preset = targetId ? findPreset(targetId, this.presets) : this.presets[0];
    if (!preset) {
      throw new Error(`Unknown model preset "${String(targetId)}"`);
    }

    this.activeDownloadAbort?.abort();
    const controller = new AbortController();
    this.activeDownloadAbort = controller;

    this.patchSnapshot({
      gpuOptIn: true,
      selectedPresetId: preset.id,
      state: 'downloading',
      lastError: null,
      downloadProgress: { progress: 0, text: `Preparando ${preset.label}...`, presetId: preset.id },
    });

    try {
      await this.gpuLease.acquire('webllm');
      await this.webLlm.init(
        preset.modelId,
        (progress, text) => {
          this.patchSnapshot({
            downloadProgress: { progress, text, presetId: preset.id },
          });
        },
        controller.signal,
      );

      this.patchSnapshot({
        state: 'ready',
        loadedPresetId: preset.id,
      });
      this.patchSnapshot({
        activeTier: this.computePreferredActiveTier(),
        downloadProgress: { progress: 1, text: `${preset.label} listo en GPU local`, presetId: preset.id },
      });
      return this.getSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.patchSnapshot({
        state: isDeviceLostError(err) ? 'error' : 'idle',
        loadedPresetId: null,
        activeTier: this.computeFallbackTier(),
        downloadProgress: null,
        lastError: msg,
      });
      throw err;
    } finally {
      if (this.activeDownloadAbort === controller) {
        this.activeDownloadAbort = null;
      }
    }
  }

  cancelDownload(): void {
    this.activeDownloadAbort?.abort();
    this.activeDownloadAbort = null;
    this.patchSnapshot({
      state: 'idle',
      downloadProgress: null,
      activeTier: this.computePreferredActiveTier(),
    });
  }

  async unloadGpu(): Promise<void> {
    await this.gpuLease.release('webllm');
    await this.webLlm.unload();
    this.patchSnapshot({
      state: 'unloaded',
      loadedPresetId: null,
      activeTier: this.computeFallbackTier(),
    });
  }

  async purgeLocalModelCache(): Promise<number> {
    this.cancelDownload();
    await this.gpuLease.release('webllm');
    const deleted = await this.webLlm.purgeCache();
    this.patchSnapshot({
      state: 'idle',
      gpuOptIn: false,
      loadedPresetId: null,
      downloadProgress: null,
      activeTier: this.computeFallbackTier(),
      lastError: null,
    });
    return deleted;
  }

  async runIntent(request: AgentTurnRequest, domainCtx: TContext): Promise<AgentTurnResult> {
    const started = Date.now();
    const now = request.now ?? new Date().toISOString();
    const origin = request.origin ?? 'local-ai';
    const actor = request.actor ?? 'local-agent';
    const warnings: string[] = [];

    // Fast-path: 0 ms / 0 token deterministic handling for quick structured commands
    const allowFastPath =
      !request.preferredTier &&
      (this.byokProvider?.config.preferDeterministicFastCommands ?? true) &&
      this.isFastDeterministicCommand?.(request.text);

    if (allowFastPath) {
      const fast = await this.runDeterministic(
        request.text,
        origin,
        actor,
        now,
        domainCtx,
        started,
        warnings,
      );
      if (fast.ok) return fast;
    }

    const selectedTier = await this.resolveTierForTurn(request.preferredTier);

    if (selectedTier === 'tier1-rules') {
      return this.runDeterministic(request.text, origin, actor, now, domainCtx, started, warnings);
    }

    try {
      return await this.runModelTier(
        selectedTier,
        request.text,
        origin,
        actor,
        now,
        domainCtx,
        started,
        warnings,
        request.task,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Fallo en ${selectedTier} (${msg}); degradado automáticamente.`);

      if (isDeviceLostError(err)) {
        this.patchSnapshot({
          state: 'error',
          loadedPresetId: null,
          activeTier: this.computeFallbackTier(),
          lastError: msg,
        });
      }

      // If Tier 0.5 BYOK failed and local WebGPU is ready, degrade to local GPU first!
      if (
        selectedTier === 'tier05-byok-provider' &&
        this.snapshot.gpuOptIn &&
        this.webLlm.state === 'ready' &&
        this.snapshot.loadedPresetId
      ) {
        const localGpuTier = this.tierForPreset(this.snapshot.loadedPresetId);
        if (localGpuTier !== 'tier1-rules') {
          try {
            const gpuRes = await this.runModelTier(
              localGpuTier,
              request.text,
              origin,
              actor,
              now,
              domainCtx,
              started,
              warnings,
              request.task,
            );
            return { ...gpuRes, degradedFrom: selectedTier };
          } catch (gpuErr) {
            warnings.push(
              `Fallo también en ${localGpuTier} (${gpuErr instanceof Error ? gpuErr.message : String(gpuErr)}).`,
            );
          }
        }
      }

      const fallback = await this.runDeterministic(
        request.text,
        origin,
        actor,
        now,
        domainCtx,
        started,
        warnings,
      );
      return { ...fallback, degradedFrom: selectedTier };
    }
  }

  dispose(): void {
    this.cancelDownload();
    this.unsubDeviceLost?.();
    this.unsubGpuLease?.();
    this.webLlm.dispose();
    this.listeners.clear();
  }

  private async resolveTierForTurn(preferred?: RuntimeTier): Promise<RuntimeTier> {
    if (preferred === 'tier1-rules') return 'tier1-rules';

    // Tier 0: Xavier/PC offload if explicitly enabled and reachable
    if (
      (preferred === 'tier0-mesh-offload' || (!preferred && this.snapshot.meshEnabled)) &&
      this.meshPort &&
      (await this.meshPort.isAvailable())
    ) {
      return 'tier0-mesh-offload';
    }

    // Tier 0.5: OpenCode Go / BYOK provider when configured
    if (
      (preferred === 'tier05-byok-provider' || !preferred) &&
      this.byokProvider &&
      this.byokProvider.isConfigured()
    ) {
      return 'tier05-byok-provider';
    }

    // Tier 3 / Tier 2: WebGPU if user opted in
    if (this.snapshot.gpuOptIn) {
      if (this.webLlm.state === 'ready' && this.snapshot.loadedPresetId) {
        await this.gpuLease.acquire('webllm');
        return this.tierForPreset(this.snapshot.loadedPresetId);
      }
      if (this.webLlm.state === 'unloaded' && this.snapshot.selectedPresetId) {
        await this.enableLocalGpu(this.snapshot.selectedPresetId);
        if (this.snapshot.loadedPresetId) {
          return this.tierForPreset(this.snapshot.loadedPresetId);
        }
      }
    }

    // Tier 1 Built-in AI if available
    if (
      this.snapshot.capabilities?.builtInAiStatus === 'available' &&
      typeof this.probeEnv?.LanguageModel?.create === 'function'
    ) {
      return 'tier1-builtin-ai';
    }

    return 'tier1-rules';
  }

  private async runModelTier(
    tier: Exclude<RuntimeTier, 'tier1-rules'>,
    userText: string,
    origin: AgentTurnRequest['origin'],
    actor: string,
    now: string,
    domainCtx: TContext,
    startedMs: number,
    warnings: string[],
    task?: ProviderTaskKind,
  ): Promise<AgentTurnResult> {
    const toolsJson = JSON.stringify(this.registry.exportLlmToolDefinitions());
    const systemPrompt = this.systemPromptBuilder(toolsJson);

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userText },
    ];

    let repairRoundsUsed = 0;
    let lastIssues: ValidationIssue[] | undefined;

    for (let attempt = 0; attempt <= this.maxRepairRounds; attempt += 1) {
      const raw = await this.invokeRawModel(tier, messages, systemPrompt, task);
      const structured = parseStructuredModelOutput(raw);

      if (!structured) {
        if (attempt < this.maxRepairRounds) {
          repairRoundsUsed += 1;
          messages.push({ role: 'assistant', content: raw });
          messages.push({
            role: 'user',
            content:
              'Responde EXCLUSIVAMENTE con un objeto JSON válido: {"reply":"...","toolCall":{"action":"...","arguments":{}}} (o sin toolCall si es respuesta informativa).',
          });
          continue;
        }
        throw new Error('INVALID_MODEL_JSON: El modelo no devolvió JSON estructurado válido.');
      }

      if (!structured.toolCall) {
        return {
          ok: true,
          tierUsed: tier,
          reply: structured.reply,
          repairRoundsUsed,
          warnings,
          latencyMs: Date.now() - startedMs,
        };
      }

      const res = await this.registry.invoke(
        structured.toolCall.action,
        structured.toolCall.arguments,
        domainCtx,
        {
          origin: origin ?? 'local-ai',
          actor: `${actor}:${tier}`,
          now,
        },
      );

      if (res.status === 'ok') {
        return {
          ok: true,
          tierUsed: tier,
          reply: structured.reply,
          actionId: res.audit.actionId,
          data: res.output,
          repairRoundsUsed,
          warnings,
          latencyMs: Date.now() - startedMs,
        };
      }

      if (res.status === 'proposed') {
        return {
          ok: true,
          tierUsed: tier,
          reply: structured.reply,
          actionId: res.proposal.actionId,
          proposalId: res.proposal.id,
          data: res.proposal,
          repairRoundsUsed,
          warnings,
          latencyMs: Date.now() - startedMs,
        };
      }

      if (res.status === 'invalid') {
        lastIssues = res.issues;
        if (attempt < this.maxRepairRounds) {
          repairRoundsUsed += 1;
          messages.push({ role: 'assistant', content: raw });
          messages.push({ role: 'user', content: formatIssuesForModel(res.issues) });
          continue;
        }
        return {
          ok: false,
          tierUsed: tier,
          reply: 'La propuesta del modelo no superó las reglas de validación de seguridad.',
          repairRoundsUsed,
          warnings,
          validationIssues: lastIssues,
          latencyMs: Date.now() - startedMs,
        };
      }

      return {
        ok: false,
        tierUsed: tier,
        reply: `No se pudo ejecutar la acción solicitada: ${res.message}`,
        repairRoundsUsed,
        warnings,
        latencyMs: Date.now() - startedMs,
      };
    }

    return {
      ok: false,
      tierUsed: tier,
      reply: 'No se pudo completar la operación tras la ronda de reparación.',
      repairRoundsUsed,
      warnings,
      validationIssues: lastIssues,
      latencyMs: Date.now() - startedMs,
    };
  }

  private async invokeRawModel(
    tier: Exclude<RuntimeTier, 'tier1-rules'>,
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    systemPrompt: string,
    task?: ProviderTaskKind,
  ): Promise<string> {
    if (tier === 'tier0-mesh-offload') {
      if (!this.meshPort) throw new Error('Mesh peer not configured');
      const userTranscript = messages
        .filter((m) => m.role !== 'system')
        .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
        .join('\n\n');
      return this.meshPort.completeJson({ system: systemPrompt, user: userTranscript });
    }

    if (tier === 'tier05-byok-provider') {
      if (!this.byokProvider || !this.byokProvider.isConfigured()) {
        throw new Error('BYOK provider not configured');
      }
      return this.byokProvider.complete({
        messages,
        task: task ?? 'chat',
        expectJson: true,
      });
    }

    if (tier === 'tier1-builtin-ai') {
      const factory = this.probeEnv?.LanguageModel?.create;
      if (typeof factory !== 'function') {
        throw new Error('Built-in LanguageModel.create unavailable');
      }
      const session = await factory({ systemPrompt });
      try {
        const prompt = messages
          .filter((m) => m.role !== 'system')
          .map((m) => `${m.role}: ${m.content}`)
          .join('\n');
        return await session.prompt(prompt);
      } finally {
        session.destroy?.();
      }
    }

    await this.gpuLease.acquire('webllm');
    return this.webLlm.generateJson(messages);
  }

  private async runDeterministic(
    text: string,
    origin: NonNullable<AgentTurnRequest['origin']>,
    actor: string,
    now: string,
    domainCtx: TContext,
    startedMs: number,
    warnings: string[],
  ): Promise<AgentTurnResult> {
    const res = await this.deterministicHandler({
      text,
      origin,
      actor: `${actor}:tier1-rules`,
      now,
      domainCtx,
      invokeAction: (actionId, input, mode) =>
        this.registry.invoke(actionId, input, domainCtx, {
          origin,
          actor: `${actor}:tier1-rules`,
          mode,
          now,
        }),
    });

    return {
      ok: res.handled,
      tierUsed: 'tier1-rules',
      reply: res.reply,
      actionId: res.actionId,
      proposalId: res.proposalId,
      data: res.data,
      repairRoundsUsed: 0,
      warnings: [...warnings, ...(res.warnings ?? [])],
      latencyMs: Date.now() - startedMs,
    };
  }

  private tierForPreset(presetId: string): RuntimeTier {
    const preset = findPreset(presetId, this.presets);
    return preset?.profile === 'desktop-full' ? 'tier3-webgpu-full' : 'tier2-webgpu-mobile';
  }

  private computePreferredActiveTier(
    hasMeshPeer = this.snapshot.meshEnabled,
    caps = this.snapshot.capabilities,
  ): RuntimeTier {
    if (this.snapshot.meshEnabled && hasMeshPeer) return 'tier0-mesh-offload';
    if (this.byokProvider?.isConfigured()) return 'tier05-byok-provider';
    if (this.snapshot.loadedPresetId) return this.tierForPreset(this.snapshot.loadedPresetId);
    if (caps?.builtInAiStatus === 'available') return 'tier1-builtin-ai';
    return 'tier1-rules';
  }

  private computeFallbackTier(): RuntimeTier {
    if (this.byokProvider?.isConfigured()) return 'tier05-byok-provider';
    if (this.snapshot.capabilities?.builtInAiStatus === 'available') return 'tier1-builtin-ai';
    return 'tier1-rules';
  }

  private patchSnapshot(patch: Partial<RuntimeSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    const copy = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(copy);
    }
  }
}
