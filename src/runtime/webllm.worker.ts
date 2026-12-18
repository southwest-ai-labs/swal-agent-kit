// @swal/agent-kit/runtime — Isolated WebGPU/WebLLM Web Worker (Shelf pattern + ADR-005)
// Zero-bundle-impact: loads @mlc-ai/web-llm lazily ONLY after explicit user opt-in (`init`).
import { isDeviceLostError, type WorkerEvent, type WorkerRequest } from './worker-protocol';

interface WebLlmEngineLike {
  chat: {
    completions: {
      create(req: {
        messages: Array<{ role: string; content: string }>;
        temperature?: number;
        max_tokens?: number;
        response_format?: { type: 'json_object' };
      }): Promise<{ choices?: Array<{ message?: { content?: string | null } }> }>;
    };
  };
  unload?: () => Promise<void>;
  interruptGenerate?: () => void;
}

interface WebLlmModuleLike {
  CreateMLCEngine: (
    modelId: string,
    opts?: {
      initProgressCallback?: (report: { progress?: number; text?: string }) => void;
    },
  ) => Promise<WebLlmEngineLike>;
}

const workerScope = self as unknown as {
  postMessage: (msg: WorkerEvent) => void;
  onmessage: ((ev: { data: WorkerRequest }) => void) | null;
  caches?: CacheStorage;
};

let engine: WebLlmEngineLike | null = null;
let loadedModelId: string | null = null;
let initCancelled = false;

function emit(ev: WorkerEvent): void {
  workerScope.postMessage(ev);
}

async function loadWebLlmModule(): Promise<WebLlmModuleLike> {
  // Dynamic specifier prevents hard build failure when @mlc-ai/web-llm is optional
  const pkg = '@mlc-ai/web-llm';
  const mod = (await import(/* @vite-ignore */ pkg)) as Partial<WebLlmModuleLike>;
  if (typeof mod.CreateMLCEngine !== 'function') {
    throw new Error('WebLLM package does not expose CreateMLCEngine.');
  }
  return mod as WebLlmModuleLike;
}

async function unloadEngine(): Promise<void> {
  if (engine && typeof engine.unload === 'function') {
    try {
      await engine.unload();
    } catch {
      // Ignore cleanup errors on lost GPU devices
    }
  }
  engine = null;
  loadedModelId = null;
}

async function purgeModelCaches(): Promise<number> {
  await unloadEngine();
  if (!workerScope.caches) return 0;
  const keys = await workerScope.caches.keys();
  let deleted = 0;
  for (const key of keys) {
    if (/webllm|mlc|tvmjs|wasm|model/i.test(key)) {
      const ok = await workerScope.caches.delete(key);
      if (ok) deleted += 1;
    }
  }
  return deleted;
}

workerScope.onmessage = async (event: { data: WorkerRequest }) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  try {
    if (msg.type === 'ping') {
      emit({ id: msg.id, type: 'pong' });
      return;
    }

    if (msg.type === 'abort') {
      initCancelled = true;
      engine?.interruptGenerate?.();
      emit({ id: msg.id, type: 'unloaded' });
      return;
    }

    if (msg.type === 'unload') {
      await unloadEngine();
      emit({ id: msg.id, type: 'unloaded' });
      return;
    }

    if (msg.type === 'purge-cache') {
      const deletedCaches = await purgeModelCaches();
      emit({ id: msg.id, type: 'cache-purged', deletedCaches });
      return;
    }

    if (msg.type === 'init') {
      initCancelled = false;
      if (engine && loadedModelId === msg.modelId) {
        emit({ id: msg.id, type: 'ready', modelId: msg.modelId });
        return;
      }
      await unloadEngine();

      const webllm = await loadWebLlmModule();
      const created = await webllm.CreateMLCEngine(msg.modelId, {
        initProgressCallback: (report) => {
          if (initCancelled) return;
          emit({
            id: msg.id,
            type: 'progress',
            progress: typeof report.progress === 'number' ? report.progress : 0,
            text: typeof report.text === 'string' ? report.text : 'Cargando modelo local...',
          });
        },
      });

      if (initCancelled) {
        await created.unload?.();
        emit({ id: msg.id, type: 'error', code: 'ABORTED', message: 'Descarga cancelada por el usuario.' });
        return;
      }

      engine = created;
      loadedModelId = msg.modelId;
      emit({ id: msg.id, type: 'ready', modelId: msg.modelId });
      return;
    }

    if (msg.type === 'generate') {
      if (!engine) {
        emit({ id: msg.id, type: 'error', code: 'NOT_INITIALIZED', message: 'El motor WebGPU no está cargado.' });
        return;
      }
      const completion = await engine.chat.completions.create({
        messages: msg.messages,
        temperature: msg.temperature ?? 0.2,
        max_tokens: msg.maxTokens ?? 768,
        response_format: { type: 'json_object' },
      });
      const text = completion.choices?.[0]?.message?.content ?? '';
      emit({ id: msg.id, type: 'result', text });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isDeviceLostError(err)) {
      await unloadEngine();
      emit({ id: msg.id, type: 'device-lost', reason: message });
    } else {
      const code = /cannot find module|failed to fetch dynamically imported/i.test(message)
        ? 'WEBLLM_NOT_INSTALLED'
        : 'WORKER_ERROR';
      emit({ id: msg.id, type: 'error', code, message });
    }
  }
};
