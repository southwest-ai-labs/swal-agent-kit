// @swal/agent-kit/voice — Hybrid STT controller (Web Speech 0 MB + MediaRecorder Opus/WebM -> BYOK or local Whisper)
import type { GpuLeaseManager } from '../runtime/gpu-lease';
import type { AudioTranscriberPort, SttMode, VoiceTranscriptResult } from './types';

export interface MediaRecorderLike {
  state: string;
  mimeType?: string;
  ondataavailable: ((ev: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((ev: { error?: Error }) => void) | null;
  start(): void;
  stop(): void;
}

export interface MediaStreamTrackLike {
  stop(): void;
}

export interface MediaStreamLike {
  getTracks(): MediaStreamTrackLike[];
}

export interface VoiceInputOptions {
  language?: string;
  mode?: SttMode;
  byokTranscriber?: AudioTranscriberPort | null;
  localWhisperTranscriber?: AudioTranscriberPort | null;
  gpuLease?: GpuLeaseManager;
  getUserMedia?: () => Promise<MediaStreamLike>;
  mediaRecorderFactory?: (stream: MediaStreamLike) => MediaRecorderLike;
}

export function pickSupportedAudioMimeType(): string {
  const MR = (globalThis as unknown as { MediaRecorder?: { isTypeSupported?: (t: string) => boolean } })
    .MediaRecorder;
  if (!MR?.isTypeSupported) return 'audio/webm';
  for (const candidate of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MR.isTypeSupported(candidate)) return candidate;
  }
  return 'audio/webm';
}

export class VoiceNoteRecorder {
  private recorder: MediaRecorderLike | null = null;
  private stream: MediaStreamLike | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;

  constructor(private readonly opts: VoiceInputOptions = {}) {}

  isSupported(): boolean {
    if (this.opts.getUserMedia && this.opts.mediaRecorderFactory) return true;
    const g = globalThis as unknown as {
      navigator?: { mediaDevices?: { getUserMedia?: unknown } };
      MediaRecorder?: unknown;
    };
    return typeof g.navigator?.mediaDevices?.getUserMedia === 'function' && typeof g.MediaRecorder === 'function';
  }

  get isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  async start(): Promise<void> {
    if (this.isRecording) return;
    const getMedia =
      this.opts.getUserMedia ??
      (() =>
        (navigator.mediaDevices.getUserMedia({ audio: true }) as unknown as Promise<MediaStreamLike>));

    const stream = await getMedia();
    this.stream = stream;
    this.chunks = [];
    this.startedAt = Date.now();

    const factory =
      this.opts.mediaRecorderFactory ??
      ((s) => {
        const mimeType = pickSupportedAudioMimeType();
        const Ctor = (globalThis as unknown as { MediaRecorder: new (st: unknown, o: unknown) => MediaRecorderLike })
          .MediaRecorder;
        return new Ctor(s, { mimeType });
      });

    const rec = factory(stream);
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };
    this.recorder = rec;
    rec.start();
  }

  async stopAndTranscribe(modeOverride?: SttMode): Promise<VoiceTranscriptResult> {
    const rec = this.recorder;
    if (!rec) {
      throw new Error('NO_ACTIVE_RECORDING');
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      rec.onstop = () => {
        const mime = rec.mimeType || 'audio/webm';
        resolve(new Blob(this.chunks, { type: mime }));
      };
      rec.onerror = (ev) => reject(ev.error ?? new Error('MediaRecorder error'));
      rec.stop();
    }).finally(() => {
      this.cleanupStream();
    });

    const durationMs = Math.max(1, Date.now() - this.startedAt);
    const mode = modeOverride ?? this.opts.mode ?? 'voice-note-byok';
    const lang = (this.opts.language ?? 'es-ES').slice(0, 2);

    if (mode === 'voice-note-whisper-local' && this.opts.localWhisperTranscriber) {
      await this.opts.gpuLease?.acquire('whisper');
      const text = await this.opts.localWhisperTranscriber.transcribe(blob, { language: lang });
      return { text: text.trim(), modeUsed: 'voice-note-whisper-local', durationMs, audioBlob: blob };
    }

    if (this.opts.byokTranscriber) {
      const text = await this.opts.byokTranscriber.transcribe(blob, { language: lang });
      return { text: text.trim(), modeUsed: 'voice-note-byok', durationMs, audioBlob: blob };
    }

    throw new Error(
      'STT_PROVIDER_UNAVAILABLE: Conecta un proveedor BYOK (OpenCode Go/OpenAI) o activa Web Speech para transcribir notas de voz.',
    );
  }

  cancel(): void {
    try {
      if (this.recorder && this.recorder.state === 'recording') {
        this.recorder.stop();
      }
    } catch {
      // ignore
    }
    this.cleanupStream();
  }

  private cleanupStream(): void {
    this.recorder = null;
    this.chunks = [];
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.stream = null;
    }
  }
}
