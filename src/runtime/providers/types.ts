// @swal/agent-kit/runtime/providers — Portable OpenCode Go / BYOK OpenAI-compatible provider contracts

export type ByokPresetId =
  | 'opencode-go'
  | 'ollama-local'
  | 'openai'
  | 'gemini-openai-compat'
  | 'custom';

export type ProviderTaskKind = 'chat' | 'routine' | 'vision' | 'audio-stt';

export interface ByokProviderPreset {
  id: ByokPresetId;
  label: string;
  defaultBaseUrl: string;
  defaultTextModel: string;
  defaultVisionModel: string;
  defaultAudioModel: string;
  requiresApiKey: boolean;
  notes: string;
}

export interface ByokProviderConfig {
  enabled: boolean;
  presetId: ByokPresetId;
  label: string;
  baseUrl: string;
  apiKey: string;
  textModel: string;
  visionModel: string;
  audioModel: string;
  /** Optional CORS proxy URL (e.g. workers/mcp /proxy/openai) when direct browser CORS is blocked */
  corsProxyUrl?: string;
  /** Route quick workout commands directly to Tier 1 deterministic (0 ms, 0 tokens) */
  preferDeterministicFastCommands: boolean;
  timeoutMs?: number;
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

export interface ByokCompletionRequest {
  messages: ChatMessage[];
  task?: ProviderTaskKind;
  expectJson?: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface ByokProviderPort {
  readonly label: string;
  readonly config: ByokProviderConfig;
  isConfigured(): boolean;
  complete(req: ByokCompletionRequest): Promise<string>;
  transcribeAudio?(audio: Blob, opts?: { language?: string; filename?: string; signal?: AbortSignal }): Promise<string>;
  testConnection(signal?: AbortSignal): Promise<{ ok: boolean; latencyMs: number; message: string }>;
}

export const BYOK_PROVIDER_PRESETS: readonly ByokProviderPreset[] = [
  {
    id: 'opencode-go',
    label: 'OpenCode Go (Gateway)',
    defaultBaseUrl: 'https://opencode.ai/inference/custom/REPLACE_CONNECTION_ID/v1',
    defaultTextModel: 'gpt-4o-mini',
    defaultVisionModel: 'gpt-4o',
    defaultAudioModel: 'whisper-1',
    requiresApiKey: true,
    notes: 'Usa tu suscripción activa de OpenCode Go con el endpoint de tu Console Gateway y Bearer token.',
  },
  {
    id: 'ollama-local',
    label: 'Ollama / Xavier LAN',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultTextModel: 'qwen2.5:7b-instruct',
    defaultVisionModel: 'llama3.2-vision:11b',
    defaultAudioModel: 'whisper-1',
    requiresApiKey: false,
    notes: 'Ejecuta modelos en tu propio PC o nodo local sin costo por token.',
  },
  {
    id: 'gemini-openai-compat',
    label: 'Gemini (OpenAI-compatible)',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultTextModel: 'gemini-2.5-flash',
    defaultVisionModel: 'gemini-2.5-flash',
    defaultAudioModel: 'whisper-1',
    requiresApiKey: true,
    notes: 'API oficial OpenAI-compatible de Google Gemini con tu propia API key.',
  },
  {
    id: 'openai',
    label: 'OpenAI (BYOK)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultTextModel: 'gpt-4o-mini',
    defaultVisionModel: 'gpt-4o',
    defaultAudioModel: 'whisper-1',
    requiresApiKey: true,
    notes: 'Conexión directa con tu clave personal de OpenAI.',
  },
  {
    id: 'custom',
    label: 'Proveedor OpenAI-compatible personalizado',
    defaultBaseUrl: 'https://api.example.com/v1',
    defaultTextModel: 'default',
    defaultVisionModel: 'default',
    defaultAudioModel: 'whisper-1',
    requiresApiKey: true,
    notes: 'Cualquier gateway compatible con /chat/completions (OpenRouter, LiteLLM, vLLM, Groq, etc.).',
  },
];

export const DEFAULT_BYOK_CONFIG: ByokProviderConfig = {
  enabled: false,
  presetId: 'opencode-go',
  label: 'OpenCode Go',
  baseUrl: BYOK_PROVIDER_PRESETS[0].defaultBaseUrl,
  apiKey: '',
  textModel: BYOK_PROVIDER_PRESETS[0].defaultTextModel,
  visionModel: BYOK_PROVIDER_PRESETS[0].defaultVisionModel,
  audioModel: BYOK_PROVIDER_PRESETS[0].defaultAudioModel,
  corsProxyUrl: '',
  preferDeterministicFastCommands: true,
  timeoutMs: 30_000,
};
