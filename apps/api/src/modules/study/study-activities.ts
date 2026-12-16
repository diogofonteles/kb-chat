import type {
  StudyActivity,
  StudyActivityKind,
  StudyErrorKind,
  StudyMoreKind,
} from '@kb-chat/contracts';
import { fold } from './study-map.js';

/**
 * A lesson's activities (KBC-202), pure: read from the AI's answer by their headings, the answer
 * key kept apart (BR-3), put in the order the person's state asks for (BR-1), and the tutor's
 * correction read back (BR-4).
 */

/** An activity as kept: with its answer key, which only the correction sees. */
export interface KeptActivity extends StudyActivity {
  readonly key: string;
  /** Asked for after the lesson ("mais um exemplo", BR-5): shown after the lesson's own. */
  readonly added?: boolean;
}

/** The heading the AI gives each kind, as the lesson's question asks for it. */
export const ACTIVITY_HEADINGS: Readonly<Record<StudyActivityKind, string>> = {
  explanation: 'Explicação',
  worked_example: 'Exemplo resolvido',
  faded_exercise: 'Exercício com passos faltando',
  open_exercise: 'Exercício aberto',
  multiple_choice: 'Múltipla escolha',
  case: 'Caso',
  retrieval: 'Pergunta sem consulta',
};

/**
 * Where the answer key starts: nothing after it is shown or streamed. Tolerant on purpose (a
 * key that slips through is worse than a section held back): any heading level, bold, the
 * plural, a colon.
 */
const KEY_LINE_START =
  /^[^\p{L}\p{N}\n]{0,8}(?:\d{1,2}[.)][^\p{L}\p{N}\n]{0,8})?gabaritos?(?![\p{L}\p{N}])/imu;
/** How a line that could still become the key's heading starts: not with a letter, or with g. */
const MAY_OPEN_KEY = /^(?:[^\p{L}]|[gG]|$)/u;

const KINDS = new Map(
  Object.entries(ACTIVITY_HEADINGS).map(([kind, heading]) => [
    fold(heading),
    kind as StudyActivityKind,
  ]),
);
const HEADING = /^#{2,3}\s+(.+?)\s*$/u;
const KEY_LINE =
  /^\s*(?:[-*]\s*)?(?:atividade\s*)?(\d{1,2})\s*[:.)-]\s*(.+)$/iu;
const MAX_BODY = 8000;
/** The most a lesson keeps (the contract's cap), its own and the ones asked for after. */
export const MAX_ACTIVITIES = 40;
/** The most exercises an interleaved list keeps (the contract's cap). */
export const MAX_LIST = 20;

/**
 * The AI's lesson: `## <heading>` sections, then `## Gabarito` with one line per activity
 * ("1: …"), numbered in the order of the sections. Text before the first heading is an
 * explanation; an unknown heading stays in the section before it.
 */
export function parseActivities(answer: string): KeptActivity[] {
  const [lesson = '', keyText = ''] = splitKey(answer);
  const sections: { kind: StudyActivityKind; lines: string[] }[] = [];
  for (const line of lesson.split('\n')) {
    const kind = kindOf(line);
    if (kind) sections.push({ kind, lines: [] });
    else if (sections.length) sections.at(-1)?.lines.push(line);
    else if (line.trim()) sections.push({ kind: 'explanation', lines: [line] });
  }
  const keys = keysOf(keyText);
  return sections
    .map((section) => ({
      kind: section.kind,
      body: section.lines.join('\n').trim().slice(0, MAX_BODY),
    }))
    .filter((section) => section.body)
    .slice(0, MAX_ACTIVITIES)
    .map((section, id) => ({ id, ...section, key: keys.get(id + 1) ?? '' }));
}

/** The lesson's text and its answer key. */
export function splitKey(answer: string): [string, string] {
  const at = answer.search(KEY_LINE_START);
  return at < 0 ? [answer, ''] : [answer.slice(0, at), answer.slice(at)];
}

function kindOf(line: string): StudyActivityKind | undefined {
  const heading = HEADING.exec(line)?.[1];
  return heading === undefined
    ? undefined
    : KINDS.get(fold(heading.replace(/[*:]/gu, '')));
}

function keysOf(text: string): Map<number, string> {
  const keys = new Map<number, string>();
  let last = 0;
  for (const line of text.split('\n').slice(1)) {
    const found = KEY_LINE.exec(line);
    if (found) {
      last = Number(found[1]);
      keys.set(last, (found[2] ?? '').trim());
    } else if (last && line.trim())
      keys.set(last, `${keys.get(last) ?? ''}\n${line.trim()}`);
  }
  return keys;
}

/** The order BR-1 asks for (ranks below); the rest keeps the lesson's order. */
const NEW_SUBJECT: readonly StudyActivityKind[] = [
  // The worked example first, then the same problem with steps missing (AC-1); the short
  // explanation consolidates before the problems with no help.
  'worked_example',
  'faded_exercise',
  'explanation',
  'open_exercise',
  'multiple_choice',
  'case',
  'retrieval',
];
const STUDIED_SUBJECT: readonly StudyActivityKind[] = [
  'retrieval',
  ...NEW_SUBJECT.filter((kind) => kind !== 'retrieval'),
];

/**
 * BR-1: a new subject starts from the worked example and guided practice; one already studied
 * starts by recalling it with no material at hand. The ids stay those of the lesson.
 */
export function inLessonOrder<T extends StudyActivity>(
  activities: readonly T[],
  studied: boolean,
): T[] {
  const ranks = studied ? STUDIED_SUBJECT : NEW_SUBJECT;
  const rank = (one: T) =>
    isAdded(one) ? ranks.length : ranks.indexOf(one.kind);
  return [...activities].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
}

const isAdded = (activity: StudyActivity): boolean =>
  'added' in activity && activity.added === true;

/** What the page gets: no key. */
export const shown = (activity: KeptActivity): StudyActivity => ({
  id: activity.id,
  kind: activity.kind,
  body: activity.body,
});

/** BR-6: an interleaved list only after two related subjects were studied. */
export function interleavingOffered(
  studied: ReadonlySet<string>,
  related: (a: string, b: string) => boolean,
): boolean {
  const nodes = [...studied];
  return nodes.some((a, at) => nodes.slice(at + 1).some((b) => related(a, b)));
}

/** The tutor's correction as the correction question asks for it. */
export interface ReadCorrection {
  readonly score: number;
  readonly errorKind: StudyErrorKind | null;
  readonly comment: string;
}

const ERROR_KINDS: readonly [RegExp, StudyErrorKind][] = [
  [/distra/u, 'distraction'],
  [/lacuna|conceit/u, 'concept_gap'],
  [/transfer/u, 'transfer_failure'],
];

/**
 * "Nota: 0,5 / Tipo de erro: lacuna conceitual / Comentário: …" read back; a grade out of 10
 * or a percentage is brought to 0–1, and a right answer has no error kind.
 */
export function parseCorrection(answer: string): ReadCorrection | null {
  const field = (label: RegExp) =>
    answer
      .split('\n')
      .map(bare)
      .find((line) => label.test(fold(line)))
      ?.replace(/^[^:]*:\s*/u, '') ?? '';
  const score = scoreOf(field(/^nota\b/u));
  const comment = commentOf(answer, field(/^comentario\b/u));
  if (score === null || !comment) return null;
  const errorKind = score >= 1 ? null : errorKindOf(field(/^tipo de erro\b/u));
  return { score, errorKind, comment };
}

/** "lacuna conceitual" → concept_gap; "nenhum" or nothing → null. */
export function errorKindOf(text: string): StudyErrorKind | null {
  const folded = fold(text);
  return ERROR_KINDS.find(([re]) => re.test(folded))?.[1] ?? null;
}

/** A line without bold, a list marker or a heading mark: "- **Nota**: 1" is "Nota: 1". */
export const bare = (line: string): string =>
  line
    .replace(/[*_]{2}/gu, '')
    .trim()
    .replace(/^(?:[-*+•]|\d{1,2}[.)]|#{1,6})\s*/u, '')
    .trim();

function scoreOf(text: string): number | null {
  const found = /(\d+(?:[.,]\d+)?)\s*(%|\/\s*10)?/u.exec(text);
  if (!found) return null;
  const value = Number((found[1] ?? '').replace(',', '.'));
  const scale = found[2]?.startsWith('%')
    ? 100
    : found[2]
      ? 10
      : value > 1
        ? 10
        : 1;
  return Math.min(1, Math.max(0, value / scale));
}

/** The comment and every line after it (it may run on). */
function commentOf(answer: string, first: string): string {
  const lines = answer.split('\n');
  const at = lines.findIndex((line) => /^comentario\b/u.test(fold(bare(line))));
  if (at < 0) return first.trim();
  return [first, ...lines.slice(at + 1)].join('\n').trim().slice(0, 4000);
}

/** The heading of the activity a "more" asks for. */
export const MORE_KINDS: Readonly<Record<StudyMoreKind, StudyActivityKind>> = {
  another_way: 'explanation',
  another_example: 'worked_example',
  harder: 'open_exercise',
};

interface Line {
  /** The segment's text not sent yet: its last line, still being written. */
  held: string;
  hidden: boolean;
  /** The start of the line being written was sent: what follows continues it. */
  midLine: boolean;
}

/**
 * A stream that never sends the answer key (BR-3). Each segment's text goes out line by line;
 * a line still being written is held while it could start the key's heading, and from the
 * key on nothing of that segment is sent. A retracted segment starts over.
 */
export function withoutKeyStream<
  E extends { type: string; text?: string; segment?: number },
>(send: (event: E) => void): (event: E) => void {
  const lines = new Map<number, Line>();
  const flush = () => {
    for (const [segment, line] of lines) {
      if (line.hidden || !line.held) continue;
      if (!KEY_LINE_START.test(line.held))
        send({ type: 'token', text: line.held, segment } as unknown as E);
      line.held = '';
    }
  };
  return (event) => {
    if (event.type === 'retract') lines.delete(event.segment ?? 0);
    if (event.type !== 'token' || event.text === undefined) {
      if (event.type === 'done') flush();
      return send(event);
    }
    const segment = event.segment ?? 0;
    const line = lines.get(segment) ?? {
      held: '',
      hidden: false,
      midLine: false,
    };
    lines.set(segment, line);
    if (line.hidden) return;
    const text = kept(line, line.held + event.text);
    if (text) send({ ...event, text });
  };
}

/** What of a segment's text may go out now; the rest stays held, or hidden from the key on. */
function kept(line: Line, text: string): string {
  let sent = '';
  let rest = text;
  if (line.midLine) {
    // The rest of a line already started is not a heading: it goes out as it is.
    const end = rest.indexOf('\n');
    if (end < 0) return rest;
    sent = rest.slice(0, end + 1);
    rest = rest.slice(end + 1);
    line.midLine = false;
  }
  const at = rest.search(KEY_LINE_START);
  if (at >= 0) {
    line.hidden = true;
    line.held = '';
    return sent + rest.slice(0, at);
  }
  const end = rest.lastIndexOf('\n') + 1;
  const last = rest.slice(end);
  // A last line that could still become the key's heading waits for its end.
  const open = MAY_OPEN_KEY.test(last);
  line.held = open ? last : '';
  line.midLine = !open;
  return sent + (open ? rest.slice(0, end) : rest);
}
