import type {
  StudyDisciplineInput,
  StudyDisciplineStatus,
} from '@kb-chat/contracts';

/**
 * KBC-207: reading a course curriculum (matriz curricular) into disciplines. The model writes
 * one line per discipline; the app parses them, proposes each status by the semester the
 * person is in (D2) and keys them, so nothing the model writes is trusted as structure.
 */
export const COURSE_READ_START = 'Você lê matrizes curriculares.';

/** The most text of a curriculum sent to the model (about 40 dense pages). */
export const COURSE_TEXT_MAX = 60_000;
/** Enough room for 80 lines of disciplines. */
export const COURSE_MAX_OUTPUT = 4_000;

export const COURSE_SYSTEM = `${COURSE_READ_START}
Recebe o texto extraído de um PDF de um curso e lista as disciplinas obrigatórias e optativas.
Escreva uma linha por disciplina, sem nada antes nem depois, no formato:
<semestre> | <nome da disciplina> | <pré-requisitos separados por ;>
O semestre é um número (1, 2, ...). Deixe os pré-requisitos vazios quando não houver.
Use os nomes como estão no texto. Não invente disciplinas. Se o texto não for uma matriz
curricular, responda só: NENHUMA`;

export const courseQuestion = (text: string): string =>
  `Texto do PDF:\n\n${text.slice(0, COURSE_TEXT_MAX)}`;

const LINE = /^\s*(\d{1,2})\s*\|\s*([^|]+?)\s*(?:\|\s*(.*?))?\s*$/u;

/** A key from a name: lower case, no accents, dashes; unique in the grid. */
function keyOf(name: string, taken: Set<string>): string {
  const base =
    name
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '')
      .slice(0, 36) || 'disciplina';
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
  taken.add(key);
  return key;
}

const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** D2: before the current semester done, the same current, after it future. */
export const proposedStatus = (
  semester: number,
  current: number,
): StudyDisciplineStatus =>
  semester < current ? 'done' : semester === current ? 'current' : 'future';

interface Parsed {
  readonly semester: number;
  readonly name: string;
  readonly needs: readonly string[];
}

function parseLines(answer: string): Parsed[] {
  const seen = new Set<string>();
  const parsed: Parsed[] = [];
  for (const line of answer.split('\n')) {
    const match = LINE.exec(line);
    const semester = Number(match?.[1]);
    const name = (match?.[2] ?? '').slice(0, 120).trim();
    if (
      !match ||
      semester < 1 ||
      semester > 20 ||
      !name ||
      seen.has(fold(name))
    )
      continue;
    seen.add(fold(name));
    const needs = (match[3] ?? '').split(';').map((one) => one.trim());
    parsed.push({ semester, name, needs: needs.filter(Boolean) });
  }
  return parsed.slice(0, 80);
}

/** The model's lines as disciplines to confirm; prerequisites only among them, by name. */
export function disciplinesOf(
  answer: string,
  current: number,
): StudyDisciplineInput[] {
  const parsed = parseLines(answer);
  const taken = new Set<string>();
  const keys = new Map(
    parsed.map((one) => [fold(one.name), keyOf(one.name, taken)]),
  );
  return parsed.map((one) => {
    const key = keys.get(fold(one.name)) ?? '';
    const requires = one.needs
      .map((need) => keys.get(fold(need)))
      .filter((need): need is string => need !== undefined && need !== key);
    return {
      key,
      name: one.name,
      semester: one.semester,
      status: proposedStatus(one.semester, current),
      requires: [...new Set(requires)],
      topic: null,
      weight: 1,
      deadlines: [],
    };
  });
}
