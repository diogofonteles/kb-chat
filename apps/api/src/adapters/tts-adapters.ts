import type { SpeakOptions, SpokenAudio, TtsPort } from '../ports/tts.js';

/** One request's text: both providers refuse long inputs (OpenAI: 4,096 characters). */
export const TTS_CHUNK_CHARS = 3_800;

/** The text in pieces at paragraph, then sentence, then word bounds. */
export function chunksOf(text: string, max = TTS_CHUNK_CHARS): string[] {
  const pieces = text
    .split(/\n{2,}|(?<=[.!?…])\s+/u)
    .flatMap((piece) => hardSplit(piece.trim(), max))
    .filter(Boolean);
  const out: string[] = [];
  for (const piece of pieces) {
    const last = out.at(-1);
    if (last !== undefined && last.length + piece.length + 1 <= max)
      out[out.length - 1] = `${last} ${piece}`;
    else out.push(piece);
  }
  return out;
}

function hardSplit(piece: string, max: number): string[] {
  const out: string[] = [];
  let rest = piece;
  while (rest.length > max) {
    const cut = rest.lastIndexOf(' ', max);
    const at = cut > 0 ? cut : max;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).trim();
  }
  return [...out, rest];
}

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, one) => sum + one.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** Each piece in turn, reporting what was charged as it goes. */
async function piecesOf(
  text: string,
  how: SpeakOptions,
  one: (input: string) => Promise<Uint8Array>,
): Promise<Uint8Array[]> {
  const parts: Uint8Array[] = [];
  for (const input of chunksOf(text)) {
    parts.push(await one(input));
    how.spent(input.length);
  }
  return parts;
}

/** A WAV file around 16-bit mono PCM. */
export function wavOf(pcm: Uint8Array, rate: number): Uint8Array {
  const header = new DataView(new ArrayBuffer(44));
  const text = (at: number, value: string) =>
    [...value].forEach((char, n) =>
      header.setUint8(at + n, char.charCodeAt(0)),
    );
  text(0, 'RIFF');
  header.setUint32(4, 36 + pcm.length, true);
  text(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  text(36, 'data');
  header.setUint32(40, pcm.length, true);
  return concat([new Uint8Array(header.buffer), pcm]);
}

interface KeyedVoice {
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
}

/** OpenAI's speech (`tts-1`, mp3): US$ 15 per million characters. */
export class OpenAiTts implements TtsPort {
  readonly voice = 'openai' as const;
  readonly model = 'tts-1';

  constructor(private readonly options: KeyedVoice) {}

  priceOf(chars: number): number {
    return chars * 15e-6;
  }

  async speak(text: string, how: SpeakOptions): Promise<SpokenAudio> {
    const parts = await piecesOf(text, how, (input) =>
      this.one(input, how.signal),
    );
    // MP3 frames stand alone: pieces played one after another make one file.
    return { bytes: concat(parts), ext: 'mp3' };
  }

  private async one(input: string, signal: AbortSignal): Promise<Uint8Array> {
    const answer = await (this.options.fetch ?? fetch)(
      'https://api.openai.com/v1/audio/speech',
      {
        method: 'POST',
        signal,
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          voice: 'alloy',
          input,
          response_format: 'mp3',
        }),
      },
    );
    if (!answer.ok) throw new Error(`OpenAI speech answered ${answer.status}`);
    return new Uint8Array(await answer.arrayBuffer());
  }
}

/** Gemini's speech (PCM 24 kHz, made into WAV); free on the free tier (ADR 0018). */
export class GeminiTts implements TtsPort {
  readonly voice = 'gemini' as const;
  readonly model = 'gemini-2.5-flash-preview-tts';

  constructor(
    private readonly options: KeyedVoice & { readonly paid: boolean },
  ) {}

  /** About 14 characters a second, 25 audio tokens a second at US$ 10 per million. */
  priceOf(chars: number): number {
    return this.options.paid ? chars * 2e-5 : 0;
  }

  async speak(text: string, how: SpeakOptions): Promise<SpokenAudio> {
    const parts = await piecesOf(text, how, (input) =>
      this.one(input, how.signal),
    );
    return { bytes: wavOf(concat(parts), 24_000), ext: 'wav' };
  }

  private async one(input: string, signal: AbortSignal): Promise<Uint8Array> {
    const answer = await (this.options.fetch ?? fetch)(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`,
      {
        method: 'POST',
        signal,
        headers: {
          'x-goog-api-key': this.options.apiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(geminiSpeech(input)),
      },
    );
    if (!answer.ok) throw new Error(`Gemini speech answered ${answer.status}`);
    const body = (await answer.json()) as {
      candidates?: {
        content?: { parts?: { inlineData?: { data?: string } }[] };
      }[];
    };
    const data = body.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!data) throw new Error('Gemini speech came back empty');
    return new Uint8Array(Buffer.from(data, 'base64'));
  }
}

const geminiSpeech = (text: string) => ({
  contents: [{ parts: [{ text }] }],
  generationConfig: {
    responseModalities: ['AUDIO'],
    speechConfig: {
      voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
    },
  },
});

/**
 * Tests and the stub server (never a paid model): a short silent WAV, a cent per thousand
 * characters so the cap and the ledger are exercised, and the calls counted.
 */
export class FakeTts implements TtsPort {
  readonly voice = 'fake' as const;
  readonly model = 'fake-tts';
  calls = 0;

  /** `failAt`: the piece (from 0) whose request fails, as a provider's 5xx would. */
  constructor(private readonly options: { readonly failAt?: number } = {}) {}

  priceOf(chars: number): number {
    return chars * 1e-5;
  }

  async speak(text: string, how: SpeakOptions): Promise<SpokenAudio> {
    this.calls += 1;
    let piece = 0;
    await piecesOf(text, how, async () => {
      if (piece++ === this.options.failAt)
        throw new Error('fake speech failed');
      return new Uint8Array();
    });
    const seconds = Math.min(30, Math.max(1, Math.ceil(text.length / 200)));
    return {
      bytes: wavOf(new Uint8Array(8_000 * 2 * seconds), 8_000),
      ext: 'wav',
    };
  }
}

const FAKE_VOICE = new FakeTts();

/**
 * KBC-208 D3: the voice of the AI a person uses: OpenAI and Gemini with their own key (Gemini
 * free on the free tier), the fake under the stub; none for subscriptions, OpenRouter and the
 * app's AI, whose house plan has no voice its budget could hold (ADR 0016).
 */
export function voiceFor(person: {
  readonly active: string;
  readonly key: string | null;
  readonly geminiPaid: boolean;
}): TtsPort | null {
  const { active, key } = person;
  if (active === 'stub') return FAKE_VOICE;
  if (active === 'openai' && key) return new OpenAiTts({ apiKey: key });
  if (active === 'gemini' && key)
    return new GeminiTts({ apiKey: key, paid: person.geminiPaid });
  return null;
}
