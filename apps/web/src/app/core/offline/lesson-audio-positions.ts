/**
 * Where a person stopped in a lesson's audio, on this device (KBC-208 BR-3, "retomar"): keyed by
 * the person, so another person here starts from the beginning, and cleared on "Sair" (BR-5).
 */
const PREFIX = 'kb-chat.lesson-audio.';

/** The person, encoded and closed by `|`: no e-mail is the start of another's (R2-04). */
const personPrefix = (person: string): string =>
  `${PREFIX}${encodeURIComponent(person)}|`;

const keyOf = (person: string, id: string): string =>
  `${personPrefix(person)}${id}`;

export function keepPosition(person: string, id: string, ms: number): void {
  try {
    localStorage.setItem(keyOf(person, id), String(Math.round(ms)));
  } catch {
    // Storage refused: the audio starts from the beginning next time.
  }
}

export function keptPosition(person: string, id: string): number {
  try {
    return Number(localStorage.getItem(keyOf(person, id)) ?? 0) || 0;
  } catch {
    return 0;
  }
}

/** Every position the person left on this device. */
export function forgetPositions(person: string): void {
  try {
    const mine = personPrefix(person);
    const keys = Array.from({ length: localStorage.length }, (_, at) =>
      localStorage.key(at),
    );
    for (const key of keys.filter((one) => one?.startsWith(mine)))
      localStorage.removeItem(key ?? '');
  } catch {
    // Storage refused: nothing was kept either.
  }
}
