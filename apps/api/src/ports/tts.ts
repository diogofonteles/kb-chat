import type { StudyVoice } from '@kb-chat/contracts';

/** Speech made from text (KBC-208 FR-3). */
export interface SpokenAudio {
  readonly bytes: Uint8Array;
  readonly ext: 'mp3' | 'wav';
}

/** A provider's voice: what it costs per character and the speech it makes. */
export interface TtsPort {
  readonly voice: StudyVoice;
  /** The model named in the spend ledger. */
  readonly model: string;
  /** US$ for this many characters (0 on a free tier). */
  priceOf(chars: number): number;
  /** Speaks piece by piece; `spent` hears each piece the provider charged for (PD-09). */
  speak(text: string, how: SpeakOptions): Promise<SpokenAudio>;
}

export interface SpeakOptions {
  readonly signal: AbortSignal;
  /** Characters of a piece the provider answered (and charged), even if a later one fails. */
  readonly spent: (chars: number) => void;
}
