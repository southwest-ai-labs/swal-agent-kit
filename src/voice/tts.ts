// @swal/agent-kit/voice — Hands-free TTS controller with cooldown/debounce & Kokoro opt-in fallback
import type { GpuLeaseManager } from '../runtime/gpu-lease';
import {
  DEFAULT_VOICE_PREFERENCES,
  type NeuralTtsPort,
  type SpeechSynthLike,
  type VoicePreferences,
} from './types';

export interface VoiceOutputOptions {
  prefs?: Partial<VoicePreferences>;
  synth?: SpeechSynthLike | null;
  utteranceFactory?: (text: string, lang: string, rate: number) => unknown;
  neuralTts?: NeuralTtsPort | null;
  gpuLease?: GpuLeaseManager;
  nowFn?: () => number;
}

/**
 * Strips markdown symbols and overly long JSON snippets so spoken coaching sounds natural.
 */
export function sanitizeForSpeech(raw: string, maxChars = 240): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_#>]+/g, ' ')
    .replace(/(^|\s)-+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1).trim()}…`;
}

export class VoiceOutputController {
  private prefs: VoicePreferences;
  private readonly synth: SpeechSynthLike | null;
  private readonly utteranceFactory: (text: string, lang: string, rate: number) => unknown;
  private neuralTts: NeuralTtsPort | null;
  private readonly gpuLease?: GpuLeaseManager;
  private readonly nowFn: () => number;
  private lastSpokenAt = 0;

  constructor(opts: VoiceOutputOptions = {}) {
    this.prefs = { ...DEFAULT_VOICE_PREFERENCES, ...(opts.prefs ?? {}) };
    this.nowFn = opts.nowFn ?? (() => Date.now());
    this.neuralTts = opts.neuralTts ?? null;
    this.gpuLease = opts.gpuLease;

    if (opts.synth !== undefined) {
      this.synth = opts.synth;
    } else if (typeof globalThis !== 'undefined' && 'speechSynthesis' in globalThis) {
      this.synth = (globalThis as unknown as { speechSynthesis: SpeechSynthLike }).speechSynthesis;
    } else {
      this.synth = null;
    }

    this.utteranceFactory =
      opts.utteranceFactory ??
      ((text, lang, rate) => {
        const Ctor = (globalThis as unknown as { SpeechSynthesisUtterance?: new (t: string) => any })
          .SpeechSynthesisUtterance;
        if (!Ctor) return { text, lang, rate };
        const u = new Ctor(text);
        u.lang = lang;
        u.rate = rate;
        const voices = this.synth?.getVoices?.() ?? [];
        const langPrefix = lang.slice(0, 2).toLowerCase();
        const match = voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
        if (match) u.voice = match;
        return u;
      });
  }

  getPreferences(): VoicePreferences {
    return { ...this.prefs };
  }

  updatePreferences(patch: Partial<VoicePreferences>): void {
    this.prefs = { ...this.prefs, ...patch };
    if (!this.prefs.ttsEnabled) {
      this.stop();
    }
  }

  setNeuralTts(port: NeuralTtsPort | null): void {
    this.neuralTts = port;
  }

  isSupported(): boolean {
    return Boolean(this.synth || this.neuralTts);
  }

  /**
   * Speaks coaching feedback respecting cooldown/debounce unless `priority: 'immediate'` is passed.
   */
  async speak(
    rawText: string,
    opts: { priority?: 'normal' | 'immediate'; bypassEnabled?: boolean } = {},
  ): Promise<{ spoken: boolean; reason?: string }> {
    if (!this.prefs.ttsEnabled && !opts.bypassEnabled) {
      return { spoken: false, reason: 'disabled' };
    }

    const text = sanitizeForSpeech(rawText);
    if (!text) return { spoken: false, reason: 'empty' };

    const now = this.nowFn();
    const isImmediate = opts.priority === 'immediate';
    if (!isImmediate && this.lastSpokenAt > 0 && now - this.lastSpokenAt < this.prefs.cooldownMs) {
      return { spoken: false, reason: 'cooldown' };
    }

    this.lastSpokenAt = now;

    if (this.prefs.ttsMode === 'kokoro-local' && this.neuralTts) {
      try {
        await this.gpuLease?.acquire('kokoro');
        await this.neuralTts.speak(text, { rate: this.prefs.ttsRate, language: this.prefs.language });
        return { spoken: true };
      } catch {
        // Fallback seamlessly to zero-download SpeechSynthesis
      }
    }

    if (!this.synth) {
      return { spoken: false, reason: 'unsupported' };
    }

    try {
      this.synth.cancel();
      const utterance = this.utteranceFactory(text, this.prefs.language, this.prefs.ttsRate);
      this.synth.speak(utterance);
      return { spoken: true };
    } catch {
      return { spoken: false, reason: 'synth-error' };
    }
  }

  stop(): void {
    try {
      this.neuralTts?.stop?.();
    } catch {
      // ignore
    }
    try {
      this.synth?.cancel();
    } catch {
      // ignore
    }
  }
}
