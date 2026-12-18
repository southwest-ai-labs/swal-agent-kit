// @swal/agent-kit/voice — Isolated lazy Whisper WebGPU/WASM Worker (0 KB in initial bundle)
// Requires opt-in installation of `@huggingface/transformers` only when local offline Whisper is enabled.

export {};

interface WhisperReq {
  id: string;
  type: 'init' | 'transcribe' | 'unload';
  modelId?: string;
  pcm?: Float32Array;
  language?: string;
}

const scope = self as unknown as {
  postMessage: (msg: unknown) => void;
  onmessage: ((ev: { data: WhisperReq }) => void) | null;
};

let transcriber: ((pcm: Float32Array, opts?: Record<string, unknown>) => Promise<{ text?: string }>) | null = null;

scope.onmessage = async (ev: { data: WhisperReq }) => {
  const msg = ev.data;
  if (!msg) return;

  try {
    if (msg.type === 'unload') {
      transcriber = null;
      scope.postMessage({ id: msg.id, type: 'unloaded' });
      return;
    }

    if (msg.type === 'init') {
      const pkg = '@huggingface/transformers';
      const mod = (await import(/* @vite-ignore */ pkg)) as {
        pipeline?: (task: string, model: string, opts?: Record<string, unknown>) => Promise<any>;
      };
      if (typeof mod.pipeline !== 'function') {
        throw new Error('WHISPER_PACKAGE_MISSING: Instala @huggingface/transformers para STT local offline.');
      }
      transcriber = await mod.pipeline(
        'automatic-speech-recognition',
        msg.modelId ?? 'onnx-community/whisper-tiny',
        { dtype: 'q4' },
      );
      scope.postMessage({ id: msg.id, type: 'ready' });
      return;
    }

    if (msg.type === 'transcribe') {
      if (!transcriber || !msg.pcm) {
        throw new Error('WHISPER_NOT_READY');
      }
      const out = await transcriber(msg.pcm, { language: msg.language ?? 'spanish' });
      scope.postMessage({ id: msg.id, type: 'result', text: out?.text ?? '' });
    }
  } catch (err) {
    scope.postMessage({
      id: msg.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
