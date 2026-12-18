// @swal/agent-kit/voice — Portable bidirectional voice (STT & TTS) contracts

export type SttMode = 'web-speech' | 'voice-note-byok' | 'voice-note-whisper-local';
export type TtsMode = 'speech-synthesis' | 'kokoro-local';

export interface VoicePreferences {
  sttMode: SttMode;
  ttsEnabled: boolean;
  ttsMode: TtsMode;
  language: string; // e.g. 'es-ES', 'es-CO', 'en-US'
  ttsRate: number;  // 0.8 .. 1.4
  cooldownMs: number; // debounce/cooldown between spoken coaching cues (default 2500ms)
}

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  sttMode: 'web-speech',
  ttsEnabled: false,
  ttsMode: 'speech-synthesis',
  language: 'es-ES',
  ttsRate: 1.05,
  cooldownMs: 2500,
};

export type VoiceRecordingState = 'idle' | 'listening' | 'recording' | 'transcribing' | 'error';

export interface VoiceTranscriptResult {
  text: string;
  modeUsed: SttMode;
  durationMs: number;
  audioBlob?: Blob;
}

export interface AudioTranscriberPort {
  transcribe(audio: Blob, opts?: { language?: string }): Promise<string>;
}

export interface SpeechSynthLike {
  cancel(): void;
  speak(utterance: unknown): void;
  getVoices?(): Array<{ lang: string; name: string }>;
}

export interface NeuralTtsPort {
  speak(text: string, opts?: { rate?: number; language?: string }): Promise<void>;
  stop?(): void;
}
