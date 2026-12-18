// @swal/agent-kit/runtime/providers — Portable OpenAI-compatible HTTP client (OpenCode Go, Ollama, Gemini, OpenAI)
import type {
  ByokCompletionRequest,
  ByokProviderConfig,
  ByokProviderPort,
  ProviderTaskKind,
} from './types';

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function trimSlashes(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function isLocalhostUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.hostname === 'localhost' ||
      u.hostname === '127.0.0.1' ||
      u.hostname === '[::1]' ||
      u.hostname.endsWith('.local')
    );
  } catch {
    return false;
  }
}

export function validateProviderBaseUrl(url: string): { ok: boolean; reason?: string } {
  const trimmed = url.trim();
  if (!trimmed) return { ok: false, reason: 'La URL del proveedor no puede estar vacía.' };
  if (trimmed.includes('REPLACE_CONNECTION_ID')) {
    return { ok: false, reason: 'Reemplaza REPLACE_CONNECTION_ID por el ID real de tu conexión.' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhostUrl(trimmed))) {
      return { ok: false, reason: 'Usa HTTPS (solo se permite HTTP para localhost/LAN local).' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'URL inválida.' };
  }
}

export class OpenAiCompatibleProvider implements ByokProviderPort {
  private readonly fetchImpl: FetchLike;

  constructor(
    public readonly config: ByokProviderConfig,
    opts: { fetchImpl?: FetchLike } = {},
  ) {
    this.fetchImpl =
      opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  get label(): string {
    return this.config.label || this.config.presetId;
  }

  isConfigured(): boolean {
    if (!this.config.enabled) return false;
    const urlCheck = validateProviderBaseUrl(this.config.baseUrl);
    if (!urlCheck.ok) return false;
    const needsKey = this.config.presetId !== 'ollama-local';
    if (needsKey && this.config.apiKey.trim().length === 0) return false;
    return this.config.textModel.trim().length > 0;
  }

  private resolveModel(task: ProviderTaskKind): string {
    if (task === 'vision' && this.config.visionModel.trim()) {
      return this.config.visionModel.trim();
    }
    if (task === 'audio-stt' && this.config.audioModel.trim()) {
      return this.config.audioModel.trim();
    }
    return this.config.textModel.trim();
  }

  private buildEndpoint(pathSuffix: string): { url: string; headers: Record<string, string> } {
    const targetUrl = `${trimSlashes(this.config.baseUrl)}${pathSuffix}`;
    const headers: Record<string, string> = {};
    if (this.config.apiKey.trim()) {
      headers.Authorization = `Bearer ${this.config.apiKey.trim()}`;
    }

    if (this.config.corsProxyUrl && this.config.corsProxyUrl.trim()) {
      headers['X-Swal-Target-Url'] = targetUrl;
      return { url: trimSlashes(this.config.corsProxyUrl), headers };
    }

    return { url: targetUrl, headers };
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    const timeoutMs = this.config.timeoutMs ?? 30_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const onAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onAbort, { once: true });

    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    }
  }

  async complete(req: ByokCompletionRequest): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('BYOK_NOT_CONFIGURED: El proveedor BYOK/OpenCode Go no está configurado.');
    }

    const task = req.task ?? 'chat';
    const { url, headers } = this.buildEndpoint('/chat/completions');
    headers['Content-Type'] = 'application/json';

    const payload: Record<string, unknown> = {
      model: this.resolveModel(task),
      messages: req.messages,
      temperature: req.temperature ?? 0.2,
      max_tokens: req.maxTokens ?? 1024,
    };

    if (req.expectJson) {
      payload.response_format = { type: 'json_object' };
    }

    const res = await this.fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      req.signal,
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `BYOK_HTTP_${res.status}: ${errText.slice(0, 220) || res.statusText || 'Provider request failed'}`,
      );
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> | null } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
        .trim();
    }
    throw new Error('BYOK_EMPTY_RESPONSE: El proveedor devolvió una respuesta vacía.');
  }

  async transcribeAudio(
    audio: Blob,
    opts: { language?: string; filename?: string; signal?: AbortSignal } = {},
  ): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('BYOK_NOT_CONFIGURED: El proveedor BYOK no está configurado para transcripción.');
    }

    const { url, headers } = this.buildEndpoint('/audio/transcriptions');
    const form = new FormData();
    form.append('file', audio, opts.filename ?? 'voice-note.webm');
    form.append('model', this.resolveModel('audio-stt'));
    if (opts.language) {
      form.append('language', opts.language);
    }

    const res = await this.fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers,
        body: form,
      },
      opts.signal,
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`BYOK_STT_HTTP_${res.status}: ${errText.slice(0, 200) || res.statusText}`);
    }

    const data = (await res.json()) as { text?: string };
    return (data.text ?? '').trim();
  }

  async testConnection(
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; message: string }> {
    const check = validateProviderBaseUrl(this.config.baseUrl);
    if (!check.ok) {
      return { ok: false, latencyMs: 0, message: check.reason ?? 'URL inválida' };
    }
    const started = Date.now();
    try {
      const reply = await this.complete({
        messages: [
          { role: 'system', content: 'Responde en JSON: {"ok":true}' },
          { role: 'user', content: 'ping' },
        ],
        expectJson: true,
        maxTokens: 32,
        temperature: 0,
        signal,
      });
      return {
        ok: reply.length > 0,
        latencyMs: Date.now() - started,
        message: `Conexión verificada con ${this.label} (${this.config.textModel}).`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
