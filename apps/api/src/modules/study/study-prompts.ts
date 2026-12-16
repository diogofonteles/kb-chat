import {
  STUDY_CARD_MAX,
  STUDY_CARD_MIN,
  TUTOR_MARK,
  formatPages,
  type PageSpan,
  type StudyAnswers,
} from '@kb-chat/contracts';

/**
 * What study mode asks the person's AI (KBC-200), as questions of a research turn: the
 * research agent already reads with the person's view, cites by page and pays with their AI.
 */

/** The first line of a lesson's question: the stub model reads the subject from it. */
export const LESSON_START = 'Aula de estudo sobre:';
export const DRAFT_START = 'Cartão de metas de estudo para:';
export const COMMENT_START = 'Comentário do tutor sobre a síntese de:';
export const PATH_START = 'Percurso de estudo para:';
export const CORRECTION_START = 'Correção de exercício sobre:';
export const MORE_START = 'Mais uma atividade sobre:';
export const INTERLEAVED_START = 'Lista intercalada sobre:';

/** A source of the subject's dossier the person may see, where the dossier places it. */
export interface LessonSource {
  readonly title: string;
  readonly pages: PageSpan | null;
}

const MAX_LESSON_WORDS = 900;

export function lessonQuestion(input: {
  readonly name: string;
  readonly description: string;
  readonly purpose: string;
  readonly sources: readonly LessonSource[];
}): string {
  const where = input.sources.map(
    (source) =>
      `- ${source.title}${source.pages ? ` (${formatPages(source.pages)})` : ''}`,
  );
  return [
    `${LESSON_START} ${input.name}`,
    ...(input.description ? [input.description] : []),
    `Objetivo do estudante: ${input.purpose}`,
    '',
    `Escreva uma aula curta (até ${MAX_LESSON_WORDS} palavras), em português, para quem estuda este assunto, usando só o acervo. O mapa do acervo põe o assunto nestes trechos; leia-os primeiro:`,
    ...where,
    '',
    'Regras da aula:',
    '- Toda afirmação que vem do acervo leva a citação da fonte com a página, como [1@p.12].',
    `- Exemplos e analogias que você criar vão num parágrafo à parte que começa com "> **${TUTOR_MARK}**", sem citação.`,
    '- Se o acervo não trouxer trechos suficientes, diga o que falta consultar e não invente.',
    '',
    ...ACTIVITIES_FORMAT,
  ].join('\n');
}

/** KBC-202 BR-1, BR-2, BR-3: the lesson's sections, each exercise with its key from the sources. */
const ACTIVITIES_FORMAT = [
  'Organize a aula nestas seções, nesta ordem, cada uma com o título exatamente assim:',
  '## Explicação — curta, com as citações.',
  '## Exemplo resolvido — um problema resolvido passo a passo, comentado, com as citações.',
  '## Exercício com passos faltando — o mesmo tipo de problema com dois ou três passos em branco (___).',
  '## Exercício aberto — um problema parecido, sem apoio.',
  '## Pergunta sem consulta — uma pergunta curta para responder de memória.',
  'Quando o assunto pedir, acrescente "## Múltipla escolha" (alternativas a) a d), pedindo a justificativa) ou "## Caso" (um caso aplicado).',
  'Por último, "## Gabarito": uma linha por seção de exercício, com o número da seção contando todas desde a primeira (por exemplo "3: …"), com a resposta esperada, o critério de correção e a citação da fonte. O estudante não vê o gabarito.',
];

/** A correction (FR-2): the activity, its key, the answer; the grade, the error kind and the source. */
export function correctionQuestion(input: {
  readonly name: string;
  readonly activity: string;
  readonly key: string;
  readonly answer: string;
}): string {
  return [
    `${CORRECTION_START} ${input.name}`,
    '',
    'Atividade:',
    input.activity,
    '',
    `Gabarito e critério: ${input.key || 'não há; corrija pelo acervo.'}`,
    `Resposta do estudante: «${input.answer}»`,
    '',
    'Corrija a resposta pelo acervo e responda só com estas três linhas:',
    'Nota: <de 0 a 1, como 0,5>',
    'Tipo de erro: <nenhum, distração, lacuna conceitual ou falha de transferência>',
    'Comentário: <até 3 frases: o que está certo, o que falta e onde está no acervo, com a citação da fonte com a página, como [1@p.12]>',
    'Distração é um erro de conta ou de leitura de quem sabe o conceito; lacuna conceitual é não saber o conceito; falha de transferência é saber o conceito e não aplicá-lo a um caso novo.',
  ].join('\n');
}

const MORE_ASKS: Readonly<Record<string, string>> = {
  another_way:
    'Explique o assunto de outro jeito: outro caminho, outra comparação, sem repetir a explicação da aula. Título: "## Explicação".',
  another_example:
    'Escreva mais um exemplo resolvido, diferente do da aula. Título: "## Exemplo resolvido".',
  harder:
    'Escreva um exercício mais difícil que os da aula. Título: "## Exercício aberto", e depois "## Gabarito" com "1: <resposta e critério, com a citação>".',
};

/** BR-5: one more activity of the kind asked, from the same sources. */
export function moreQuestion(input: {
  readonly name: string;
  readonly kind: string;
  readonly lesson: string;
}): string {
  return [
    `${MORE_START} ${input.name}`,
    '',
    MORE_ASKS[input.kind] ?? MORE_ASKS['another_way'] ?? '',
    'Use só o acervo e cite a fonte com a página, como [1@p.12].',
    '',
    'A aula que o estudante já leu (não repita):',
    input.lesson.slice(0, 6000),
  ].join('\n');
}

/** FR-4: exercises that mix the subjects studied, with no label saying which is which. */
export function interleavedQuestion(input: {
  readonly topicTitle: string;
  readonly subjects: readonly string[];
}): string {
  return [
    `${INTERLEAVED_START} ${input.topicTitle}`,
    `Assuntos já estudados: ${input.subjects.join('; ')}`,
    '',
    'Escreva de 4 a 6 exercícios que misturem esses assuntos, em ordem embaralhada, sem dizer de qual assunto é cada um. Cada um com o título "## Exercício aberto" ou "## Múltipla escolha".',
    'Por último, "## Gabarito": uma linha por exercício ("1: …"), com a resposta, o critério e a citação da fonte com a página, como [1@p.12].',
  ].join('\n');
}

export function draftQuestion(input: {
  readonly topicTitle: string;
  readonly answers: StudyAnswers;
  readonly subjects: readonly string[];
}): string {
  const { answers } = input;
  return [
    `${DRAFT_START} ${input.topicTitle}`,
    `Para quê: ${answers.purpose}`,
    ...(answers.deadline ? [`Até quando: ${answers.deadline}`] : []),
    ...(answers.start ? [`De onde parte: ${answers.start}`] : []),
    ...(answers.materials ? [`Materiais: ${answers.materials}`] : []),
    ...(input.subjects.length
      ? [`Assuntos do mapa: ${input.subjects.slice(0, 20).join('; ')}`]
      : []),
    '',
    `Responda só com ${STUDY_CARD_MIN} a ${STUDY_CARD_MAX} linhas, cada uma começando com "Vou conseguir", sobre o que o estudante saberá fazer com o que há no acervo.`,
  ].join('\n');
}

export function commentQuestion(input: {
  readonly name: string;
  readonly summary: string;
}): string {
  return [
    `${COMMENT_START} ${input.name}`,
    `Síntese do estudante: «${input.summary}»`,
    '',
    'Comente em até 3 frases: o que está certo e o que revisar, com citação quando usar o acervo.',
  ].join('\n');
}

const GOAL_LINE = /^\s*(?:[-*•]|\d+[.)])?\s*(Vou conseguir\b.*)$/iu;
const CITATION = /\s*\[\d{1,4}(?:@[^\]]*)?\]/gu;

/** The "Vou conseguir…" lines of the AI's answer, without citations; at most the card's maximum. */
export function cardLines(answer: string): string[] {
  const lines = answer
    .split('\n')
    .map((line) => GOAL_LINE.exec(line.replace(/\*\*/gu, ''))?.[1])
    .filter((line): line is string => Boolean(line))
    .map((line) => line.replace(CITATION, '').replace(/\*\*/gu, '').trim())
    .filter((line) => line.length > 'Vou conseguir'.length)
    .map((line) => line.slice(0, 300));
  return [...new Set(lines)].slice(0, STUDY_CARD_MAX);
}

/**
 * A card from the map when the AI gave too few lines: one goal per subject, then general
 * ones, so the person always has something to edit (FR-2).
 */
export function fallbackCard(subjects: readonly string[]): string[] {
  const fromSubjects = subjects
    .slice(0, STUDY_CARD_MAX - 1)
    .map((name) => `Vou conseguir explicar ${name} com as minhas palavras`);
  const general = [
    'Vou conseguir dizer onde no material está cada assunto',
    'Vou conseguir resolver as questões do material sem consultar',
    'Vou conseguir ligar os assuntos do acervo entre si',
  ];
  return [...fromSubjects, ...general].slice(
    0,
    Math.max(STUDY_CARD_MIN, Math.min(STUDY_CARD_MAX, fromSubjects.length + 1)),
  );
}

/** Up to three sentences of the tutor's comment (FR-5); a citation's "p.12" ends none. */
export function threeSentences(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  const ends = sentenceEnds(flat);
  const third = ends[2];
  return third === undefined ? flat : flat.slice(0, third + 1);
}

/** Where sentences end: a run of . ! ? outside brackets (its last mark). */
function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  let depth = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (char === '[') depth += 1;
    if (char === ']') depth = Math.max(0, depth - 1);
    const mark = depth === 0 && END_MARKS.includes(char);
    if (mark && !END_MARKS.includes(text.charAt(at + 1))) ends.push(at);
  }
  return ends;
}

const END_MARKS = '.!?';

const TUTOR_PARAGRAPH = new RegExp(
  String.raw`^>\s*\*\*${TUTOR_MARK.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\*\*`,
  'u',
);

/** The tutor's own explanation never carries a citation (BR-3): citations in it are dropped. */
export function withUncitedTutor(body: string): string {
  return body
    .split(/\n{2,}/u)
    .map((paragraph) =>
      TUTOR_PARAGRAPH.test(paragraph.trim())
        ? paragraph.replace(CITATION, '')
        : paragraph,
    )
    .join('\n\n');
}

/** How much of a syllabus goes into the path's question (a syllabus is a page or two). */
const MAX_SYLLABUS_CHARS = 6000;

/** BR-1's order: the syllabus's text, else the map's subjects, else the sources. */
function pathSource(input: {
  readonly syllabus: { readonly title: string; readonly text: string } | null;
  readonly subjects: readonly string[];
}): string[] {
  if (input.syllabus)
    return [
      `Ementa enviada ao acervo, “${input.syllabus.title}”. Siga os tópicos dela, na ordem dela:`,
      input.syllabus.text.slice(0, MAX_SYLLABUS_CHARS),
      // The map's names, so a syllabus topic the map covers keeps its material (I3).
      ...(input.subjects.length
        ? [
            '',
            `Quando um tópico da ementa for um destes assuntos do mapa do acervo, escreva-o com o nome do mapa: ${input.subjects.slice(0, 60).join('; ')}`,
          ]
        : []),
    ];
  if (input.subjects.length)
    return [
      `Assuntos do mapa do acervo: ${input.subjects.slice(0, 60).join('; ')}`,
    ];
  return [
    'O acervo não tem ementa nem mapa: procure nas fontes os assuntos que o objetivo pede.',
  ];
}

/**
 * The path's question (KBC-201 FR-1): the goal, its card and, by BR-1's order, the syllabus's
 * text, the map's subjects or nothing (the AI searches the sources). One line per subject back.
 */
export function pathQuestion(input: {
  readonly topicTitle: string;
  readonly purpose: string;
  readonly card: readonly string[];
  readonly syllabus: { readonly title: string; readonly text: string } | null;
  readonly subjects: readonly string[];
}): string {
  const source = pathSource(input);
  return [
    `${PATH_START} ${input.topicTitle}`,
    `Objetivo do estudante: ${input.purpose}`,
    'Metas do cartão:',
    ...input.card.map((line, at) => `${at + 1}. ${line}`),
    '',
    ...source,
    '',
    'Responda só com uma linha por assunto, na ordem de estudo, neste formato:',
    '- <assunto> | <essencial, intermediária, aprofundamento ou opcional> | precisa: <assunto>; <assunto> | metas: <números das metas>',
    'A profundidade vem da finalidade do objetivo. Um assunto que não serve a nenhuma meta fica sem metas. "precisa" lista só assuntos desta mesma lista.',
  ].join('\n');
}
