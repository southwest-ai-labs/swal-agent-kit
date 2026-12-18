// @swal/agent-kit/runtime — Typed postMessage protocol for isolated WebGPU LLM Worker

export type WorkerRequest =
  | { id: string; type: 'init'; modelId: string }
  | {
      id: string;
      type: 'generate';
      messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
      maxTokens?: number;
      temperature?: number;
    }
  | { id: string; type: 'abort' }
  | { id: string; type: 'unload' }
  | { id: string; type: 'purge-cache' }
  | { id: string; type: 'ping' };

export type WorkerEvent =
  | { id: string; type: 'progress'; progress: number; text: string }
  | { id: string; type: 'ready'; modelId: string }
  | { id: string; type: 'result'; text: string }
  | { id: string; type: 'unloaded' }
  | { id: string; type: 'cache-purged'; deletedCaches: number }
  | { id: string; type: 'pong' }
  | { id?: string; type: 'device-lost'; reason: string }
  | { id: string; type: 'error'; code: string; message: string };

export function isDeviceLostError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('device lost') ||
    msg.includes('device-lost') ||
    msg.includes('gpudevice') ||
    msg.includes('out of memory') ||
    msg.includes('oom') ||
    msg.includes('allocation failed') ||
    msg.includes('context lost')
  );
}
