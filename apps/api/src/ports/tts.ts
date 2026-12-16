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
  speak(text: string, signal: AbortSignal): Promise<SpokenAudio>;
}
