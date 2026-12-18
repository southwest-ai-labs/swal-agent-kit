// @swal/agent-kit/voice — Isolated lazy Kokoro-82M ONNX TTS Worker (0 KB in initial bundle)
// Requires opt-in installation of `kokoro-js` only when local neural TTS is enabled.

export {};

interface KokoroReq {
  id: string;
  type: 'init' | 'synthesize' | 'unload';
  text?: string;
  voice?: string;
}

const scope = self as unknown as {
  postMessage: (msg: unknown) => void;
  onmessage: ((ev: { data: KokoroReq }) => void) | null;
};

let ttsModel: { generate: (text: string, opts?: { voice?: string }) => Promise<{ audio: Float32Array; sampling_rate: number }> } | null = null;

scope.onmessage = async (ev: { data: KokoroReq }) => {
  const msg = ev.data;
  if (!msg) return;

  try {
    if (msg.type === 'unload') {
      ttsModel = null;
      scope.postMessage({ id: msg.id, type: 'unloaded' });
      return;
    }

    if (msg.type === 'init') {
      const pkg = 'kokoro-js';
      const mod = (await import(/* @vite-ignore */ pkg)) as {
        KokoroTTS?: { from_pretrained: (id: string, opts?: Record<string, unknown>) => Promise<any> };
      };
      if (!mod.KokoroTTS?.from_pretrained) {
        throw new Error('KOKORO_PACKAGE_MISSING: Instala kokoro-js para TTS neural local.');
      }
      ttsModel = await mod.KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-ONNX', { dtype: 'q8' });
      scope.postMessage({ id: msg.id, type: 'ready' });
      return;
    }

    if (msg.type === 'synthesize') {
      if (!ttsModel || !msg.text) {
        throw new Error('KOKORO_NOT_READY');
      }
      const res = await ttsModel.generate(msg.text, { voice: msg.voice });
      scope.postMessage({
        id: msg.id,
        type: 'audio',
        audio: res.audio,
        samplingRate: res.sampling_rate,
      });
    }
  } catch (err) {
    scope.postMessage({
      id: msg.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
