import type {
  StudyErrorKind,
  StudyTutorDetour,
  StudyTutorStrategy,
} from '@kb-chat/contracts';
import { bare, errorKindOf } from './study-activities.js';
import { fold } from './study-map.js';

/** First lines the stub and the E2E's fake AI recognise (KBC-204). */
export const TUTOR_START = 'Tutor de estudo sobre:';
export const CHECK_START = 'Verificação de "já sei isso" sobre:';

const MAX_LESSON_CHARS = 3000;
const MAX_HISTORY = 8;
const MAX_LINE = 600;

/** What one tutor turn knows: the subject, the lesson, the path around it and the conversation. */
export interface TutorContext {
  readonly name: string;
  readonly lesson: string;
  /** The subject's prerequisites on the path, by name (BR-2's detours go only there). */
  readonly prerequisites: readonly string[];
  readonly history: readonly {
    readonly role: 'person' | 'tutor';
    readonly text: string;
  }[];
  readonly message: string;
  /** BR-1: the person asked for the solution, or two hints went by. */
  readonly solution: boolean;
  readonly hints: number;
  readonly strategy: StudyTutorStrategy | null;
  readonly detour: StudyTutorDetour | null;
}

const STRATEGY_WORDS: readonly [StudyTutorStrategy, string][] = [
  ['hint', 'pista'],
  ['question', 'pergunta'],
  ['explanation', 'explicação'],
  ['detour', 'desvio'],
  ['cases', 'casos'],
  ['solution', 'solução'],
  ['answer', 'resposta'],
];

export const STRATEGY_LABELS: Readonly<Record<StudyTutorStrategy, string>> = {
  hint: 'pista',
  question: 'pergunta socrática',
  explanation: 'explicação direta',
  detour: 'desvio para o fundamento',
  cases: 'casos variados',
  solution: 'solução comentada',
  answer: 'resposta',
  check: 'verificação',
};

const REPLY_FORMAT = [
  'Responda exatamente neste formato:',
  'Tipo de erro: <certo, distração, lacuna conceitual, falha de transferência, ou nenhum se a última mensagem do estudante não foi uma tentativa>',
  'Estratégia: <pista, pergunta, explicação, desvio, casos, solução ou resposta>',
  'Desvio: <o nome de um dos pré-requisitos acima, "fim" ao voltar de um desvio, ou nada>',
  'Motivo: <uma frase dizendo por que mudou de estratégia, só quando mudar>',
  'Mensagem:',
  '<o que você diz ao estudante, curto, citando o acervo com a página, como [1@p.12]>',
];

const ERROR_RULES = [
  'Diante de uma tentativa errada, o tipo de erro decide a intervenção:',
  '- distração: só aponte o que conferir, sem explicar o conceito;',
  '- lacuna conceitual: explique de outro jeito ou abra um desvio curto para o pré-requisito que falta;',
  '- falha de transferência: proponha casos variados do mesmo conceito.',
];

/** The tutor's request for one turn (BR-1 to BR-3, BR-5); the rules a prompt cannot keep are kept in code. */
export function tutorQuestion(input: TutorContext): string {
  return [
    `${TUTOR_START} ${input.name}`,
    '',
    ...ruleLines(input),
    '',
    ...REPLY_FORMAT,
    '',
    'A aula que o estudante leu:',
    input.lesson.slice(0, MAX_LESSON_CHARS),
    '',
    'A conversa até aqui:',
    ...input.history
      .slice(-MAX_HISTORY)
      .map(
        (one) =>
          `${one.role === 'person' ? 'Estudante' : 'Tutor'}: ${one.text.slice(0, MAX_LINE)}`,
      ),
    '',
    `Última mensagem do estudante: «${input.message}»`,
  ].join('\n');
}

/** BR-1 to BR-5 for this turn: the hints left, any open detour, the collection only. */
function ruleLines(input: TutorContext): string[] {
  const lines = [
    'Você é o tutor do estudante neste assunto: ensine, não entregue a resposta pronta.',
    `Pré-requisitos no percurso: ${input.prerequisites.join('; ') || 'nenhum'}.`,
  ];
  if (input.detour)
    lines.push(
      `Vocês estão num desvio curto sobre ${input.detour.name}. Quando o estudante mostrar que entendeu, escreva "Desvio: fim" e volte a ${input.name}.`,
    );
  lines.push(
    input.solution
      ? 'Agora mostre a solução comentada, passo a passo, com a citação da fonte (Estratégia: solução).'
      : `Pistas já dadas: ${input.hints} de 2. Diante de uma tentativa errada, dê só a menor pista útil (Estratégia: pista ou pergunta) e nunca a solução.`,
    'Quando a tentativa estiver certa, escreva "Tipo de erro: certo" e "Estratégia: resposta", confirme e siga.',
    ...ERROR_RULES,
    'Use só o acervo. Se o acervo não cobrir o que foi perguntado, diga que o acervo não cobre e não invente.',
  );
  return lines;
}

/** BR-4: one to three questions that prove the subject known, with their keys. */
export function checkQuestion(input: {
  readonly name: string;
  readonly lesson: string;
}): string {
  return [
    `${CHECK_START} ${input.name}`,
    '',
    'O estudante diz que já sabe este assunto. Escreva de 1 a 3 perguntas curtas que provem isso, cada uma com o título "## Pergunta sem consulta".',
    'Por último, "## Gabarito": uma linha por pergunta ("1: …"), com a resposta esperada, o critério e a citação da fonte com a página, como [1@p.12].',
    '',
    'A aula do assunto:',
    input.lesson.slice(0, MAX_LESSON_CHARS),
  ].join('\n');
}

/** The tutor's reply read back; a reply without the format is all message, strategy unknown. */
export interface TutorReply {
  readonly errorKind: StudyErrorKind | null;
  /** "Tipo de erro: certo": the attempt was judged right (BR-1); "nenhum" is no attempt. */
  readonly right: boolean;
  readonly strategy: StudyTutorStrategy | null;
  /** A prerequisite's name, "end" when coming back, or null. */
  readonly detour: string | null;
  readonly reason: string | null;
  readonly message: string;
}

const FIELD = /^(tipo de erro|estrategia|desvio|motivo|mensagem)\s*:\s*(.*)$/u;

export function parseTutorReply(answer: string): TutorReply {
  const fields = new Map<string, string>();
  const lines = answer.split('\n');
  let body = -1;
  for (const [at, line] of lines.entries()) {
    const found = FIELD.exec(fold(bare(line)));
    if (!found) continue;
    const [, label = '', value = ''] = found;
    fields.set(label, valueOf(bare(line)) || value);
    if (label === 'mensagem') {
      body = at;
      break;
    }
  }
  const rest = body < 0 ? '' : lines.slice(body + 1).join('\n');
  const message = [fields.get('mensagem') ?? '', rest].join('\n').trim();
  return {
    errorKind: errorKindOf(fields.get('tipo de erro') ?? ''),
    right: fold(fields.get('tipo de erro') ?? '').startsWith('cert'),
    strategy: strategyOf(fields.get('estrategia') ?? ''),
    detour: detourOf(fields.get('desvio') ?? ''),
    reason: fields.get('motivo')?.trim() || null,
    message: body < 0 ? withoutFields(lines) : message,
  };
}

/** A reply with some fields but no "Mensagem:": the rest of it, without the field lines. */
const withoutFields = (lines: readonly string[]): string =>
  lines
    .filter((line) => !FIELD.test(fold(bare(line))))
    .join('\n')
    .trim();

/** The value after the label, as the model wrote it (accents kept). */
const valueOf = (line: string): string =>
  line.replace(/^[^:]*:\s*/u, '').trim();

function strategyOf(text: string): StudyTutorStrategy | null {
  const folded = fold(text);
  return (
    STRATEGY_WORDS.find(([, word]) => folded.startsWith(fold(word)))?.[0] ??
    null
  );
}

function detourOf(text: string): string | null {
  const clean = text.replace(/[«»"“”.]/gu, '').trim();
  const folded = fold(clean);
  if (!clean || /^(nada|nenhum|-|nao)$/u.test(folded)) return null;
  return /^fim\b/u.test(folded) ? 'end' : clean;
}
