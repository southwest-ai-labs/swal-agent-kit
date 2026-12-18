// @swal/agent-kit/runtime — Portable types for 5-tier local GPU, BYOK & fallback inference
import type { ActionOrigin, AuditEntry, InvokeResponse, ValidationIssue } from '../types';
import type { ProviderTaskKind } from './providers/types';

export type RuntimeTier =
  | 'tier0-mesh-offload'
  | 'tier05-byok-provider'
  | 'tier3-webgpu-full'
  | 'tier2-webgpu-mobile'
  | 'tier1-builtin-ai'
  | 'tier1-rules';

export type ModelProfile = 'mobile-lite' | 'desktop-full';

export interface ModelPreset {
  id: string;
  modelId: string;
  profile: ModelProfile;
  label: string;
  approxDownloadMb: number;
  minMaxBufferBytes: number;
  minDeviceMemoryGb: number;
  contextWindow: number;
  description: string;
}

export type BuiltInAiAvailability = 'available' | 'downloadable' | 'unavailable';

export interface DeviceCapabilities {
  probedAt: string;
  hasWebGpu: boolean;
  adapterName: string | null;
  maxBufferSize: number;
  deviceMemoryGb: number | null;
  isMobile: boolean;
  hasBuiltInAi: boolean;
  builtInAiStatus: BuiltInAiAvailability;
  hasMeshPeer: boolean;
  recommendedTier: RuntimeTier;
  recommendedPresetId: string | null;
  reasons: string[];
}

export type EngineState =
  | 'idle'
  | 'probing'
  | 'downloading'
  | 'ready'
  | 'generating'
  | 'unloaded'
  | 'error';

export interface DownloadProgress {
  progress: number; // 0..1
  text: string;
  presetId: string;
}

export interface RuntimeSnapshot {
  state: EngineState;
  activeTier: RuntimeTier;
  capabilities: DeviceCapabilities | null;
  selectedPresetId: string | null;
  loadedPresetId: string | null;
  downloadProgress: DownloadProgress | null;
  gpuOptIn: boolean;
  meshEnabled: boolean;
  byokEnabled: boolean;
  byokLabel: string | null;
  lastError: string | null;
}

export interface RuntimeProbeEnv {
  navigator?: {
    gpu?: {
      requestAdapter?: () => Promise<{
        info?: { description?: string; vendor?: string; architecture?: string };
        limits?: { maxBufferSize?: number };
      } | null>;
    };
    deviceMemory?: number;
    userAgent?: string;
  };
  LanguageModel?: {
    availability?: () => Promise<string>;
    create?: (opts?: { systemPrompt?: string }) => Promise<{
      prompt: (text: string) => Promise<string>;
      destroy?: () => void;
    }>;
  };
}

export interface LlmToolCall {
  action: string;
  arguments: Record<string, unknown>;
}

export interface StructuredModelResponse {
  reply: string;
  toolCall?: LlmToolCall;
}

export interface MeshOffloadPort {
  readonly peerLabel: string;
  isAvailable(): Promise<boolean>;
  completeJson(prompt: {
    system: string;
    user: string;
    signal?: AbortSignal;
  }): Promise<string>;
}

export interface DeterministicIntentContext<TContext> {
  text: string;
  origin: ActionOrigin;
  actor: string;
  now: string;
  domainCtx: TContext;
  invokeAction: (
    actionIdOrMcpName: string,
    input: unknown,
    mode?: 'propose' | 'direct',
  ) => Promise<InvokeResponse>;
}

export interface DeterministicIntentResult {
  handled: boolean;
  reply: string;
  actionId?: string;
  proposalId?: string;
  data?: unknown;
  warnings?: string[];
  audit?: AuditEntry;
}

export type DeterministicIntentHandler<TContext> = (
  ctx: DeterministicIntentContext<TContext>,
) => Promise<DeterministicIntentResult>;

export interface AgentTurnRequest {
  text: string;
  origin?: ActionOrigin;
  actor?: string;
  preferredTier?: RuntimeTier;
  task?: ProviderTaskKind;
  now?: string;
}

export interface AgentTurnResult {
  ok: boolean;
  tierUsed: RuntimeTier;
  reply: string;
  actionId?: string;
  proposalId?: string;
  data?: unknown;
  repairRoundsUsed: number;
  degradedFrom?: RuntimeTier;
  warnings: string[];
  validationIssues?: ValidationIssue[];
  latencyMs: number;
}

export interface WebLlmClientPort {
  readonly state: EngineState;
  readonly loadedModelId: string | null;
  init(
    modelId: string,
    onProgress?: (progress: number, text: string) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  generateJson(
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    opts?: { maxTokens?: number; temperature?: number; signal?: AbortSignal },
  ): Promise<string>;
  unload(): Promise<void>;
  purgeCache(): Promise<number>;
  onDeviceLost(listener: (reason: string) => void): () => void;
  dispose(): void;
}
