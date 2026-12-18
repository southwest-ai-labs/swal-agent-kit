// @swal/agent-kit/runtime — Curated WebGPU model presets & safe capability probing
import type {
  BuiltInAiAvailability,
  DeviceCapabilities,
  ModelPreset,
  RuntimeProbeEnv,
  RuntimeTier,
} from './types';

export const PROBE_TIMEOUT_MS = 3000;

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export const DEFAULT_MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: 'qwen-0.5b-mobile',
    modelId: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    profile: 'mobile-lite',
    label: 'Ligero Móvil (Qwen 0.5B)',
    approxDownloadMb: 460,
    minMaxBufferBytes: 256 * MIB,
    minDeviceMemoryGb: 4,
    contextWindow: 4096,
    description: 'Rápido en teléfonos con WebGPU; ideal para comandos cortos y tool calling.',
  },
  {
    id: 'llama-1b-mobile',
    modelId: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    profile: 'mobile-lite',
    label: 'Equilibrado Móvil (Llama 1B)',
    approxDownloadMb: 780,
    minMaxBufferBytes: 512 * MIB,
    minDeviceMemoryGb: 6,
    contextWindow: 4096,
    description: 'Mayor comprensión en español para teléfonos de gama media-alta.',
  },
  {
    id: 'qwen-1.5b-desktop',
    modelId: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    profile: 'desktop-full',
    label: 'Completo GPU (Qwen 1.5B)',
    approxDownloadMb: 1150,
    minMaxBufferBytes: 1 * GIB,
    minDeviceMemoryGb: 8,
    contextWindow: 8192,
    description: 'Recomendado para PC/laptop o móviles gama alta; planifica y ajusta rutinas completas.',
  },
  {
    id: 'qwen-3b-desktop',
    modelId: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    profile: 'desktop-full',
    label: 'Avanzado Desktop (Qwen 3B)',
    approxDownloadMb: 1950,
    minMaxBufferBytes: 1 * GIB,
    minDeviceMemoryGb: 12,
    contextWindow: 8192,
    description: 'Máxima calidad local en desktop con GPU dedicada (ej. RX 6600 / RTX / Apple Silicon).',
  },
];

export function findPreset(
  presetId: string,
  presets: readonly ModelPreset[] = DEFAULT_MODEL_PRESETS,
): ModelPreset | undefined {
  return presets.find((p) => p.id === presetId || p.modelId === presetId);
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

function detectMobileUa(ua: string | undefined): boolean {
  if (!ua) return false;
  return /Android|iPhone|iPad|iPod|Mobile|webOS/i.test(ua);
}

function normalizeBuiltInStatus(raw: string | null | undefined): BuiltInAiAvailability {
  if (!raw) return 'unavailable';
  const s = raw.toLowerCase();
  if (s === 'available' || s === 'readily') return 'available';
  if (s === 'downloadable' || s === 'after-download' || s === 'downloading') return 'downloadable';
  return 'unavailable';
}

export async function probeDeviceCapabilities(
  env?: RuntimeProbeEnv,
  opts: {
    timeoutMs?: number;
    hasMeshPeer?: boolean;
    presets?: readonly ModelPreset[];
    now?: string;
  } = {},
): Promise<DeviceCapabilities> {
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  const presets = opts.presets ?? DEFAULT_MODEL_PRESETS;
  const runtimeEnv: RuntimeProbeEnv =
    env ??
    (typeof globalThis !== 'undefined' ? (globalThis as unknown as RuntimeProbeEnv) : {});

  const nav = runtimeEnv.navigator;
  const isMobile = detectMobileUa(nav?.userAgent);
  const deviceMemoryGb =
    typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
      ? nav.deviceMemory
      : null;

  const reasons: string[] = [];

  // 1. Probe Built-in Prompt API (zero download)
  let builtInAiStatus: BuiltInAiAvailability = 'unavailable';
  if (typeof runtimeEnv.LanguageModel?.availability === 'function') {
    const raw = await withTimeout(
      runtimeEnv.LanguageModel.availability(),
      timeoutMs,
      'unavailable',
    );
    builtInAiStatus = normalizeBuiltInStatus(raw);
    if (builtInAiStatus !== 'unavailable') {
      reasons.push(`Built-in AI detectada (${builtInAiStatus}).`);
    }
  }

  // 2. Probe WebGPU adapter + buffer limits (never downloads anything)
  let hasWebGpu = false;
  let adapterName: string | null = null;
  let maxBufferSize = 0;

  if (typeof nav?.gpu?.requestAdapter === 'function') {
    const adapter = await withTimeout(nav.gpu.requestAdapter(), timeoutMs, null);
    if (adapter) {
      hasWebGpu = true;
      maxBufferSize =
        typeof adapter.limits?.maxBufferSize === 'number' ? adapter.limits.maxBufferSize : 256 * MIB;
      adapterName =
        adapter.info?.description ||
        [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ') ||
        'WebGPU Adapter';
      reasons.push(
        `WebGPU disponible (${adapterName}, maxBuffer ${Math.round(maxBufferSize / MIB)} MiB).`,
      );
    } else {
      reasons.push('navigator.gpu existe pero no devolvió un adaptador WebGPU utilizable.');
    }
  } else {
    reasons.push('Sin soporte WebGPU en este navegador; operando en Tier 1 determinista.');
  }

  const hasMeshPeer = Boolean(opts.hasMeshPeer);
  if (hasMeshPeer) {
    reasons.push('Nodo personal (Xavier/PC) disponible para offload cifrado (Tier 0).');
  }

  // 3. Classify recommended tier & safest preset
  let recommendedTier: RuntimeTier = 'tier1-rules';
  let recommendedPresetId: string | null = null;

  if (hasWebGpu) {
    const canRunFull =
      !isMobile &&
      maxBufferSize >= 1 * GIB &&
      (deviceMemoryGb === null || deviceMemoryGb >= 8);

    const canRunMobile =
      maxBufferSize >= 256 * MIB &&
      (deviceMemoryGb === null || deviceMemoryGb >= 4);

    if (canRunFull) {
      recommendedTier = 'tier3-webgpu-full';
      const desktopPreset = presets.find((p) => p.profile === 'desktop-full') ?? presets[0];
      recommendedPresetId = desktopPreset?.id ?? null;
    } else if (canRunMobile) {
      recommendedTier = 'tier2-webgpu-mobile';
      const mobilePreset = presets.find((p) => p.profile === 'mobile-lite') ?? presets[0];
      recommendedPresetId = mobilePreset?.id ?? null;
      if (isMobile) {
        reasons.push('Perfil móvil ligero recomendado para evitar presión de RAM/batería.');
      }
    } else {
      reasons.push('Memoria/buffer WebGPU insuficiente para LLM local; se mantiene Tier 1.');
    }
  }

  if (recommendedTier === 'tier1-rules') {
    if (builtInAiStatus === 'available') {
      recommendedTier = 'tier1-builtin-ai';
    } else if (hasMeshPeer) {
      recommendedTier = 'tier0-mesh-offload';
    }
  }

  return {
    probedAt: opts.now ?? new Date().toISOString(),
    hasWebGpu,
    adapterName,
    maxBufferSize,
    deviceMemoryGb,
    isMobile,
    hasBuiltInAi: builtInAiStatus !== 'unavailable',
    builtInAiStatus,
    hasMeshPeer,
    recommendedTier,
    recommendedPresetId,
    reasons,
  };
}
