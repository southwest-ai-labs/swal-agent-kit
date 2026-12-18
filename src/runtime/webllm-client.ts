// @swal/agent-kit/runtime — Main-thread WebGPU Worker client with VRAM lifecycle & device-lost recovery
import { newId } from '../safety';
import type { EngineState, WebLlmClientPort } from './types';
import type { WorkerEvent, WorkerRequest } from './worker-protocol';

export interface WorkerLike {
  postMessage(msg: WorkerRequest): void;
  terminate(): void;
  onmessage: ((ev: { data: WorkerEvent }) => void) | null;
  onerror: ((ev: { message?: string }) => void) | null;
}

export interface VisibilitySource {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WebLlmClientOptions {
  workerFactory?: () => WorkerLike;
  visibilitySource?: VisibilitySource | null;
  idleUnloadMs?: number;
}

interface PendingCall {
  resolve: (ev: WorkerEvent) => void;
  reject: (err: Error) => void;
  onProgress?: (progress: number, text: string) => void;
}

export class WebLlmWorkerClient implements WebLlmClientPort {
  private worker: WorkerLike | null = null;
  private pending = new Map<string, PendingCall>();
  private deviceLostListeners = new Set<(reason: string) => void>();
  private _state: EngineState = 'idle';
  private _loadedModelId: string | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleUnloadMs: number;
  private readonly workerFactory: () => WorkerLike;
  private readonly visibilitySource: VisibilitySource | null;
  private readonly onVisibilityBound: () => void;

  constructor(opts: WebLlmClientOptions = {}) {
    this.idleUnloadMs = opts.idleUnloadMs ?? 120_000;
    this.workerFactory =
      opts.workerFactory ??
      (() =>
        new Worker(new URL('./webllm.worker.ts', import.meta.url), {
          type: 'module',
        }) as unknown as WorkerLike);

    if (opts.visibilitySource !== undefined) {
      this.visibilitySource = opts.visibilitySource;
    } else if (typeof document !== 'undefined') {
      this.visibilitySource = document as unknown as VisibilitySource;
    } else {
      this.visibilitySource = null;
    }

    this.onVisibilityBound = () => this.handleVisibilityChange();
    this.visibilitySource?.addEventListener('visibilitychange', this.onVisibilityBound);
  }

  get state(): EngineState {
    return this._state;
  }

  get loadedModelId(): string | null {
    return this._loadedModelId;
  }

  onDeviceLost(listener: (reason: string) => void): () => void {
    this.deviceLostListeners.add(listener);
    return () => this.deviceLostListeners.delete(listener);
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker;
    const w = this.workerFactory();
    w.onmessage = (ev) => this.handleMessage(ev.data);
    w.onerror = (ev) => {
      const reason = ev?.message || 'WebGPU Worker crashed unexpectedly';
      this.triggerDeviceLost(reason);
    };
    this.worker = w;
    return w;
  }

  private handleVisibilityChange(): void {
    if (!this.visibilitySource) return;
    if (this.visibilitySource.visibilityState === 'hidden') {
      if (this._state === 'ready' && this.idleUnloadMs > 0) {
        this.clearHideTimer();
        this.hideTimer = setTimeout(() => {
          void this.unload();
        }, this.idleUnloadMs);
      }
    } else {
      this.clearHideTimer();
    }
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private triggerDeviceLost(reason: string): void {
    this._state = 'error';
    this._loadedModelId = null;
    for (const [, call] of this.pending) {
      call.reject(new Error(`WEBGPU_DEVICE_LOST: ${reason}`));
    }
    this.pending.clear();
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    for (const listener of this.deviceLostListeners) {
      listener(reason);
    }
  }

  private handleMessage(ev: WorkerEvent): void {
    if (!ev || typeof ev !== 'object') return;

    if (ev.type === 'device-lost') {
      this.triggerDeviceLost(ev.reason);
      return;
    }

    const call = ev.id ? this.pending.get(ev.id) : undefined;
    if (!call) return;

    if (ev.type === 'progress') {
      call.onProgress?.(ev.progress, ev.text);
      return;
    }

    this.pending.delete(ev.id);
    if (ev.type === 'error') {
      const err = new Error(`${ev.code}: ${ev.message}`);
      call.reject(err);
      return;
    }

    call.resolve(ev);
  }

  private send(
    req: WorkerRequest,
    onProgress?: (progress: number, text: string) => void,
    signal?: AbortSignal,
  ): Promise<WorkerEvent> {
    const worker = this.ensureWorker();
    return new Promise<WorkerEvent>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('ABORTED: Operation cancelled.'));
        return;
      }

      const onAbort = () => {
        this.pending.delete(req.id);
        worker.postMessage({ id: newId('abort'), type: 'abort' });
        reject(new Error('ABORTED: Operation cancelled.'));
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      this.pending.set(req.id, {
        onProgress,
        resolve: (ev) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(ev);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      worker.postMessage(req);
    });
  }

  async init(
    modelId: string,
    onProgress?: (progress: number, text: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    this._state = 'downloading';
    try {
      const ev = await this.send({ id: newId('init'), type: 'init', modelId }, onProgress, signal);
      if (ev.type !== 'ready') {
        throw new Error(`Unexpected worker response during init: ${ev.type}`);
      }
      this._loadedModelId = ev.modelId;
      this._state = 'ready';
    } catch (err) {
      if ((this._state as string) !== 'error') {
        this._state = 'idle';
      }
      throw err;
    }
  }

  async generateJson(
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    opts: { maxTokens?: number; temperature?: number; signal?: AbortSignal } = {},
  ): Promise<string> {
    if (this._state !== 'ready') {
      throw new Error('WebGPU engine is not ready.');
    }
    this._state = 'generating';
    try {
      const ev = await this.send(
        {
          id: newId('gen'),
          type: 'generate',
          messages,
          maxTokens: opts.maxTokens,
          temperature: opts.temperature,
        },
        undefined,
        opts.signal,
      );
      this._state = 'ready';
      if (ev.type !== 'result') {
        throw new Error(`Unexpected worker response during generate: ${ev.type}`);
      }
      return ev.text;
    } catch (err) {
      if (this._state === 'generating') {
        this._state = 'ready';
      }
      throw err;
    }
  }

  async unload(): Promise<void> {
    this.clearHideTimer();
    if (!this.worker) {
      this._state = 'unloaded';
      this._loadedModelId = null;
      return;
    }
    try {
      await this.send({ id: newId('unload'), type: 'unload' });
    } catch {
      // Ignore if worker already died
    }
    this._loadedModelId = null;
    this._state = 'unloaded';
  }

  async purgeCache(): Promise<number> {
    this.clearHideTimer();
    if (!this.worker) {
      // Best-effort purge directly from main thread Cache API when worker was never started
      this._loadedModelId = null;
      this._state = 'idle';
      if (typeof caches === 'undefined') return 0;
      const keys = await caches.keys();
      let deleted = 0;
      for (const k of keys) {
        if (/webllm|mlc|tvmjs|wasm|model/i.test(k)) {
          if (await caches.delete(k)) deleted += 1;
        }
      }
      return deleted;
    }
    const ev = await this.send({ id: newId('purge'), type: 'purge-cache' });
    this._loadedModelId = null;
    this._state = 'idle';
    return ev.type === 'cache-purged' ? ev.deletedCaches : 0;
  }

  dispose(): void {
    this.clearHideTimer();
    this.visibilitySource?.removeEventListener('visibilitychange', this.onVisibilityBound);
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.deviceLostListeners.clear();
    this._loadedModelId = null;
    this._state = 'idle';
  }
}
