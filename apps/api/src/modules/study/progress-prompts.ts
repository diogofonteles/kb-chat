import type { DiagnosticQuestion } from '../../ports/study-evidence.js';
import { bare } from './study-activities.js';
import { fold } from './study-map.js';

/** KBC-205 FR-2: the first line names the subjects, so the stub can answer without a model. */
export const DIAGNOSTIC_START = 'Diagnóstico inicial sobre:';

export const DIAGNOSTIC_MIN = 10;
export const DIAGNOSTIC_MAX = 15;

/** BR-3: 10 to 15 questions of rising difficulty over the path's subjects, each with its key. */
export function diagnosticQuestion(
  subjects: readonly { readonly name: string }[],
): string {
  const names = subjects.map((one) => one.name);
  return [
    `${DIAGNOSTIC_START} ${names.join('; ')}`,
    '',
    `Escreva de ${DIAGNOSTIC_MIN} a ${DIAGNOSTIC_MAX} perguntas curtas de dificuldade crescente sobre estes assuntos, do mais básico ao mais avançado, para descobrir o que o estudante já sabe. Use só o acervo.`,
    'Cada pergunta neste formato, sem nada antes:',
    '## Pergunta N',
    'Assunto: <exatamente um dos nomes da lista>',
    '<o enunciado, que se responde em uma ou duas frases sem consultar>',
    'Gabarito: <a resposta esperada, curta, citando o acervo com a página, como [1@p.12]>',
  ].join('\n');
}

const HEADING = /^#{1,4}\s*pergunta\b/u;
const SUBJECT = /^assunto\s*:\s*(.+)$/u;
const KEY = /^gabarito\s*:\s*(.+)$/u;

/**
 * The questions read back, each tied to a subject of the path by name; a question naming no
 * subject of the path, or without a key, is dropped. At most DIAGNOSTIC_MAX are kept.
 */
export function parseDiagnostic(
  answer: string,
  subjects: readonly { readonly node: string; readonly name: string }[],
): DiagnosticQuestion[] {
  const byName = new Map(subjects.map((one) => [fold(one.name), one]));
  return sections(answer)
    .map((lines) => questionOf(lines, byName))
    .filter((one): one is DiagnosticQuestion => one !== null)
    .slice(0, DIAGNOSTIC_MAX);
}

function sections(answer: string): string[][] {
  const found: string[][] = [];
  for (const line of answer.split('\n')) {
    if (HEADING.test(fold(line.trim()))) found.push([]);
    else found.at(-1)?.push(line);
  }
  return found;
}

function questionOf(
  lines: readonly string[],
  byName: ReadonlyMap<string, { readonly node: string; readonly name: string }>,
): DiagnosticQuestion | null {
  let subject: { readonly node: string; readonly name: string } | undefined;
  let key = '';
  const body: string[] = [];
  for (const line of lines) {
    const plain = bare(line);
    const named = SUBJECT.exec(fold(plain));
    const keyed = KEY.exec(fold(plain));
    if (named) subject = byName.get(fold(valueOf(plain)));
    else if (keyed) key = valueOf(plain);
    else body.push(line);
  }
  const text = body.join('\n').trim();
  return subject && key && text
    ? { node: subject.node, name: subject.name, body: text, key }
    : null;
}

/** What follows the label, as written (accents kept). */
const valueOf = (line: string): string =>
  line.replace(/^[^:]*:\s*/u, '').trim();
