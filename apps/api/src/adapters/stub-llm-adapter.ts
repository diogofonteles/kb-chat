import { setTimeout as sleep } from 'node:timers/promises';
import {
  BATCH_PROMPT_START,
  CONDENSE_PROMPT_START,
  PLAN_SWEEP_TOOL,
} from '../modules/research/index.js';
import {
  COMMENT_START,
  CORRECTION_START,
  DRAFT_START,
  INTERLEAVED_START,
  LESSON_START,
  MORE_START,
  PATH_START,
} from '../modules/study/study-prompts.js';
import { DIAGNOSTIC_START } from '../modules/study/progress-prompts.js';
import { COURSE_READ_START } from '../modules/study/course-prompts.js';
import { CHECK_START, TUTOR_START } from '../modules/study/tutor-prompts.js';
import type {
  AgentChunk,
  AgentLlmPort,
  AgentMessage,
  AgentStreamOptions,
  LlmChunk,
  LlmMessage,
  LlmPrice,
  LlmStreamOptions,
  ToolDefinition,
} from '../ports/llm.js';

/** One scripted model reply: tool calls (arguments as objects) or the final text. */
export type StubReply =
  | {
      readonly toolCalls: readonly {
        readonly name: string;
        readonly arguments: Record<string, unknown>;
      }[];
      /** Written before the tool calls: the agent thinking aloud, then retracted (ADR 0009). */
      readonly thought?: string;
    }
  | { readonly text: string };

/** The default script's thought before it reads (E2E shows it as "Pensando: …"). */
export const STUB_THOUGHT =
  'Um dos documentos parece tratar disso; confiro o trecho. ';

export interface StubLlmOptions {
  readonly answer?: string;
  readonly balance?: number | null;
  readonly configured?: boolean;
  readonly tokenDelayMs?: number;
  /** Agent replies by call position in the turn; past the end (or toolChoice "none") it answers. */
  readonly script?: readonly StubReply[];
  /** Cost reported per agent call; default: US$ 1 per million tokens. */
  readonly usdPerCall?: number;
  /** How its turns are paid; default per token (a subscription in tests of that path). */
  readonly billing?: AgentLlmPort['billing'];
  /** The model name it reports; default "stub/model". */
  readonly model?: string;
  /** What the forced last call (toolChoice "none") writes; default: an answer citing [n]. */
  readonly finalText?: string;
  /** Its price per token; default US$ 1 per million (a zero price is a free model). */
  readonly price?: LlmPrice;
  /** What a sweep batch call writes (KBC-030); default: one finding on its first document. */
  readonly batchReply?: (user: string) => string;
  /** Milliseconds each agent call waits before replying (parallelism tests). */
  readonly callDelayMs?: number;
}

/** A sweep's batch or condensing call (KBC-030): no tools, findings as lines. */
const isBatch = (messages: AgentHistory): boolean => {
  const system = messages[0]?.content ?? '';
  return (
    system.startsWith(BATCH_PROMPT_START) ||
    system.startsWith(CONDENSE_PROMPT_START)
  );
};

/**
 * A question with this marker makes each sweep batch take a moment (E2E only), so the
 * estimate and the progress can be seen (KBC-030).
 */
export const STUB_SLOW_SWEEP = '[varredura lenta]';
const SLOW_BATCH_MS = 700;

const batchDelay = (messages: AgentHistory): number =>
  isBatch(messages) && (messages[1]?.content ?? '').includes(STUB_SLOW_SWEEP)
    ? SLOW_BATCH_MS
    : 0;

/** The default exhaustive orchestrator (KBC-030): it plans the whole topic at once. */
function planReply(question: string): StubReply {
  return {
    toolCalls: [
      {
        name: PLAN_SWEEP_TOOL,
        arguments: { target: {}, extract: question.slice(0, 1000) || 'tudo' },
      },
    ],
  };
}

/** One finding on the batch's first document; condensing keeps the lines as they are. */
function defaultBatchReply(user: string): string {
  if (user.startsWith('Achados')) return user.split('\n').slice(1).join('\n');
  const title = /^\[D1\] ([^·\n]+)/m.exec(user)?.[1]?.trim();
  return title ? `- [D1] “${title}” trata do assunto — “trecho”` : 'NENHUM';
}

const DEFAULT_ANSWER = 'Segundo o acervo, a natureza é sétupla [1].';

/**
 * A curriculum read by the stub (KBC-207): "Nº semestre" opens a semester, each line after it
 * is a discipline, "(pré-requisito: X; Y)" its prerequisites. No semester: not a curriculum.
 */
function stubCourse(text: string): string {
  let semester = 0;
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    const header = /^(\d{1,2})\s*[ºo°]\s*semestre/iu.exec(raw.trim());
    if (header) semester = Number(header[1]);
    else if (semester > 0 && raw.trim()) {
      const needs = /\(pré-requisitos?:\s*([^)]*)\)/iu.exec(raw)?.[1] ?? '';
      const name = raw.replace(/\(.*\)/u, '').trim();
      lines.push(`${semester} | ${name} | ${needs}`);
    }
  }
  return lines.length > 0 ? lines.join('\n') : 'NENHUMA';
}

/**
 * E2E hooks of the stub (KBC-029), in the question: "[lento]" makes each agent call wait
 * STUB_SLOW_CALL_MS (a turn long enough to reload or stop), "[falha]" makes the call fail.
 */
export const STUB_SLOW_MARKER = '[lento]';
export const STUB_FAIL_MARKER = '[falha]';
export const STUB_SLOW_CALL_MS = 1500;

async function honorMarkers(question: string, signal: AbortSignal) {
  if (question.includes(STUB_SLOW_MARKER))
    await pause(STUB_SLOW_CALL_MS, signal);
  if (question.includes(STUB_FAIL_MARKER))
    throw new Error('stub model failure');
}

const questionOf = (messages: AgentHistory): string =>
  messages[lastUserIndex(messages)]?.content ?? '';

/** Waits, or less when the turn is stopped meanwhile. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => undefined);
/** A query no document contains, so the default script has to search again (AC-1). */
export const STUB_NONSENSE_QUERY = 'xqzw kplvm';

type AgentHistory = readonly AgentMessage[];

const lastUserIndex = (messages: AgentHistory): number =>
  messages.findLastIndex((m) => m.role === 'user');

/** Model calls already made in this turn: the assistant tool-call messages after the question. */
const callsInTurn = (messages: AgentHistory): number =>
  messages
    .slice(lastUserIndex(messages) + 1)
    .filter((m) => m.role === 'assistant').length;

const lastToolOutput = (messages: AgentHistory): string =>
  messages.findLast((m) => m.role === 'tool')?.content ?? '';

/** The first "[n] Title" of the latest tool output (without its " · autoria: …" label). */
function firstReference(
  messages: AgentHistory,
): { n: number; title: string } | null {
  const match = /^\[(\d+)\] ([^\n—·]+)/m.exec(lastToolOutput(messages));
  return match?.[1] && match[2]
    ? { n: Number(match[1]), title: match[2].trim() }
    : null;
}

/**
 * The default research script (KB_CHAT_LLM=stub): a search that finds nothing, a search
 * with the question, a read of the first hit and an answer citing it.
 */
function defaultReply(messages: AgentHistory): StubReply {
  const call = callsInTurn(messages);
  const question = messages[lastUserIndex(messages)]?.content ?? '';
  if (call === 0) return search(STUB_NONSENSE_QUERY, 'exact');
  if (call === 1) return search(studySubject(question) ?? question, 'all');
  const first = firstReference(messages);
  if (call === 2 && first)
    return {
      thought: STUB_THOUGHT,
      toolCalls: [
        {
          name: 'read_document',
          arguments: {
            document: first.n,
            around: studySubject(question) ?? question,
          },
        },
      ],
    };
  return { text: finalText(messages) };
}

const search = (query: string, mode: string): StubReply => ({
  toolCalls: [{ name: 'search_collection', arguments: { query, mode } }],
});

/** "- [n] “Título” trata do assunto" as the sweep's merged findings list it (KBC-030). */
const FOUND = /^- \[(\d+)\] “([^”]+)” trata do assunto/m;

const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * KBC-099: when the document read is a track, the paragraph anchor ("[0:41]") of the first
 * paragraph that says a word of the question, for a citation "[n@0:41]"; else null.
 */
function trackAnchor(output: string, question: string): string | null {
  if (!output.includes('Como citar:')) return null;
  const words = fold(question)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 3);
  for (const match of output.matchAll(/^\[((?:\d+:)?\d+:\d{2})\] (.*)$/gmu))
    if (words.some((word) => fold(match[2] ?? '').includes(word)))
      return match[1] ?? null;
  return null;
}

/**
 * KBC-199: when the document read is paged, the page (or slide) of the marker before the
 * first line that says a word of the question, for a citation "[n@p.12]"; a photo is
 * "[n@p.1]"; else null.
 */
function pageAnchor(output: string, question: string): string | null {
  if (output.includes('Como citar: é a foto')) return 'p.1';
  if (!output.includes('Como citar: o texto traz o marcador')) return null;
  const words = fold(question)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 3);
  let page: string | null = null;
  for (const line of output.split('\n')) {
    const marker = /<!-- (página|slide) (\d+) -->/u.exec(line);
    if (marker)
      page = marker[1] === 'slide' ? `slide ${marker[2]}` : `p.${marker[2]}`;
    else if (page && words.some((word) => fold(line).includes(word)))
      return page;
  }
  return null;
}

/**
 * KBC-200: a study question (lesson, goal card, tutor's comment) names its subject on the
 * first line; the stub searches and reads with that, not with the whole prompt.
 */
function studySubject(question: string): string | null {
  const first = question.split('\n', 1)[0] ?? '';
  for (const start of [
    LESSON_START,
    DRAFT_START,
    COMMENT_START,
    PATH_START,
    CORRECTION_START,
    MORE_START,
    INTERLEAVED_START,
    TUTOR_START,
    CHECK_START,
    DIAGNOSTIC_START,
  ])
    if (first.startsWith(start)) {
      const rest = first.slice(start.length).trim();
      // An interleaved list or a diagnostic names several subjects: the stub looks up the first.
      return start === INTERLEAVED_START || start === DIAGNOSTIC_START
        ? (rest.split(';')[0] ?? rest).trim()
        : rest;
    }
  return null;
}

/** What the stub writes for a study question (KBC-200), around the citation it found. */
function studyText(question: string, cited: string): string | null {
  const subject = studySubject(question);
  if (subject === null) return null;
  if (question.startsWith(DRAFT_START))
    return [
      `Vou conseguir explicar ${subject} com as minhas palavras ${cited}`,
      `Vou conseguir dizer em que página do material está cada assunto`,
      `Vou conseguir resolver as questões do material sem consultar`,
    ].join('\n');
  if (question.startsWith(COMMENT_START))
    return `A síntese acerta o essencial ${cited}. Reveja os números do material. Depois siga para o próximo assunto.`;
  if (question.startsWith(TUTOR_START))
    return tutorText(question, subject, cited);
  if (question.startsWith(CHECK_START)) return checkText(cited);
  if (question.startsWith(DIAGNOSTIC_START))
    return diagnosticText(question, cited);
  return activityText(question, subject, cited) ?? lessonText(subject, cited);
}

/** KBC-202: a lesson in sections, each exercise keyed in "## Gabarito". */
function lessonText(subject: string, cited: string): string {
  return [
    '## Explicação',
    `${subject}: segundo o material, o assunto é tratado assim ${cited}.`,
    '> **Explicação do tutor:** pense nisso como uma linha de produção, em que cada etapa prepara a seguinte.',
    '## Exemplo resolvido',
    `Uma glicose dá 4 ATP na fase de pagamento e gasta 2 na de investimento: saldo de 2 ATP ${cited}.`,
    '## Exercício com passos faltando',
    'Investimento: ___ ATP gastos. Pagamento: 4 ATP. Saldo: ___ ATP.',
    '## Exercício aberto',
    `Qual é o saldo de ATP de ${subject}? Explique a conta.`,
    '## Pergunta sem consulta',
    `Sem olhar o material: o que acontece em ${subject}?`,
    '## Gabarito',
    `3: 2 gastos; saldo de 2 ATP ${cited}`,
    `4: saldo de 2 ATP: 4 produzidos menos 2 gastos ${cited}`,
    `5: a ideia central do material sobre ${subject} ${cited}`,
  ].join('\n\n');
}

/** KBC-204: the tutor's reply in its format; the reply's fields as one line each. */
const tutorReply = (fields: {
  kind: string;
  strategy: string;
  detour?: string;
  reason?: string;
  message: string;
}): string =>
  [
    `Tipo de erro: ${fields.kind}`,
    `Estratégia: ${fields.strategy}`,
    `Desvio: ${fields.detour ?? 'nada'}`,
    ...(fields.reason ? [`Motivo: ${fields.reason}`] : []),
    'Mensagem:',
    fields.message,
  ].join('\n');

/**
 * KBC-204: the tutor as the stub plays it: the solution when it is due, back from a detour on
 * "entendi", a detour to the first prerequisite on "não sei o que é", right on a "2", else a hint.
 */
function tutorText(question: string, subject: string, cited: string): string {
  const said =
    /Última mensagem do estudante: «([\s\S]*)»/u.exec(question)?.[1] ?? '';
  const detour = /desvio curto sobre ([^.]+)\./u.exec(question)?.[1];
  const need = /Pré-requisitos no percurso: ([^.;]+)/u.exec(question)?.[1];
  if (question.includes('Agora mostre a solução'))
    return tutorReply({
      kind: 'nenhum',
      strategy: 'solução',
      message: `Solução comentada: 4 ATP produzidos menos 2 gastos dão saldo de 2 ATP ${cited}.`,
    });
  if (detour && /entendi/iu.test(said))
    return tutorReply({
      kind: 'nenhum',
      strategy: 'explicação',
      detour: 'fim',
      reason: `${detour} ficou claro, então voltamos ao assunto.`,
      message: `De volta a ${subject}: com ${detour} claro, refaça a conta ${cited}.`,
    });
  return tutorAttempt({ said, need, cited });
}

/** KBC-204: the stub's reading of an attempt: a gap, a right "2", else a slip. */
function tutorAttempt(at: {
  said: string;
  need: string | undefined;
  cited: string;
}): string {
  const { said, need, cited } = at;
  if (/não sei o que é/iu.test(said) && need && need !== 'nenhum')
    return tutorReply({
      kind: 'lacuna conceitual',
      strategy: 'desvio',
      detour: need,
      message: `Vamos dar um passo atrás e ver ${need} ${cited}.`,
    });
  if (/\b2\b/u.test(said))
    return tutorReply({
      kind: 'certo',
      strategy: 'resposta',
      message: `Isso mesmo ${cited}.`,
    });
  return tutorReply({
    kind: 'distração',
    strategy: 'pista',
    message: `Pista: confira quantos ATP a fase de investimento gasta ${cited}.`,
  });
}

/** KBC-204: three check questions; "2", "4" and "10" answer them. */
function checkText(cited: string): string {
  return [
    '## Pergunta sem consulta',
    'Quantos ATP de saldo uma glicose dá?',
    '## Pergunta sem consulta',
    'Quantos ATP a fase de pagamento produz?',
    '## Pergunta sem consulta',
    'Em quantas etapas a via acontece?',
    '## Gabarito',
    `1: 2 ATP ${cited}`,
    `2: 4 ATP ${cited}`,
    `3: 10 etapas ${cited}`,
  ].join('\n\n');
}

/** KBC-205: ten questions over the subjects named, in turn; every key is 2 (stub). */
function diagnosticText(question: string, cited: string): string {
  const first = question.split('\n', 1)[0] ?? '';
  const names = first
    .slice(DIAGNOSTIC_START.length)
    .split(';')
    .map((name) => name.trim())
    .filter(Boolean);
  return Array.from({ length: 10 }, (_, n) => {
    const name = names[n % names.length] ?? 'o assunto';
    return [
      `## Pergunta ${n + 1}`,
      `Assunto: ${name}`,
      `Sobre ${name}: quantos ATP de saldo uma glicose dá? (${n + 1})`,
      `Gabarito: 2 ATP ${cited}`,
    ].join('\n');
  }).join('\n\n');
}

/** KBC-202: right when the answer has the key's first number. */
function correctionText(question: string, cited: string): string {
  const key = /Gabarito e critério: (.*)/u.exec(question)?.[1] ?? '';
  const answer =
    /Resposta do estudante: «([\s\S]*)»/u.exec(question)?.[1] ?? '';
  const number = /\d+/u.exec(key)?.[0];
  const right =
    number !== undefined && new RegExp(`\\b${number}\\b`, 'u').test(answer);
  return right
    ? `Nota: 1\nTipo de erro: nenhum\nComentário: Certo: é o que o material diz ${cited}.`
    : `Nota: 0\nTipo de erro: lacuna conceitual\nComentário: O saldo não é esse: o material conta ${number ?? 'outro valor'} ${cited}.`;
}

/** KBC-202: a correction, one more activity, or an interleaved list. */
function activityText(
  question: string,
  subject: string,
  cited: string,
): string | null {
  if (question.startsWith(CORRECTION_START))
    return correctionText(question, cited);
  if (question.startsWith(MORE_START))
    return /mais difícil/u.test(question)
      ? `## Exercício aberto\n\nCalcule o saldo de ${subject} a partir de duas glicoses.\n\n## Gabarito\n\n1: saldo de 4 ATP ${cited}`
      : `## Explicação\n\nOutro jeito de ver ${subject}: como um orçamento, em que se gasta antes de ganhar ${cited}.`;
  if (question.startsWith(INTERLEAVED_START))
    return [
      '## Exercício aberto',
      'Quantos ATP de saldo uma glicose dá?',
      '## Exercício aberto',
      'O que uma enzima muda numa reação?',
      '## Gabarito',
      `1: 2 ATP ${cited}`,
      `2: a energia de ativação ${cited}`,
    ].join('\n\n');
  return null;
}

/**
 * A study path (KBC-201) as the stub writes it: the syllabus's units, else the map's subjects,
 * else two subjects of its own; each needs the one before; "curiosidade" makes all optional.
 */
function pathText(question: string): string {
  const units = [...question.matchAll(/Unidade \d+: ([^.]+)\./gu)].map(
    (unit) => unit[1] ?? '',
  );
  const mapLine = question
    .split('\n')
    .find((line) => line.startsWith('Assuntos do mapa do acervo: '));
  const subjects = units.length
    ? units
    : mapLine
      ? mapLine.slice('Assuntos do mapa do acervo: '.length).split('; ')
      : ['Fundamentos', 'Aplicações'];
  const depth = /curiosidade/iu.test(question) ? 'opcional' : 'essencial';
  return subjects
    .map(
      (name, at) =>
        `- ${name} | ${depth} | precisa: ${subjects[at - 1] ?? ''} | metas: ${(at % 3) + 1}`,
    )
    .join('\n');
}

function finalText(messages: AgentHistory): string {
  const asked = messages[lastUserIndex(messages)]?.content ?? '';
  if (asked.startsWith(PATH_START)) return pathText(asked);
  const question = studySubject(asked) ?? asked;
  const found = FOUND.exec(question);
  if (found)
    return `Segundo o acervo, “${found[2]}” trata do assunto [${found[1]}].`;
  const read = firstReference(messages);
  // A correction reads the key it is given, and a diagnostic names the path's subjects: both
  // are written even when the search found nothing for their first line (KBC-205).
  if (!read && asked.startsWith(CORRECTION_START))
    return correctionText(asked, '');
  if (!read && asked.startsWith(DIAGNOSTIC_START))
    return diagnosticText(asked, '');
  if (!read) return 'Procurei no acervo e não encontrei documentos sobre isso.';
  const anchor =
    trackAnchor(lastToolOutput(messages), question) ??
    pageAnchor(lastToolOutput(messages), question);
  const cite = anchor ? `${read.n}@${anchor}` : `${read.n}`;
  return (
    studyText(asked, `[${cite}]`) ??
    `Segundo o acervo, “${read.title}” trata do assunto [${cite}].`
  );
}

/**
 * Deterministic model for tests and E2E (KB_CHAT_LLM=stub): a fixed answer for `stream`
 * and a scripted research turn for `streamAgent`, at US$ 1 per million tokens.
 */
export class StubLlmAdapter implements AgentLlmPort {
  readonly model: string;
  readonly billing: AgentLlmPort['billing'];
  /** Messages of the last call, calls made and tokens handed out, for assertions. */
  lastMessages: readonly AgentMessage[] = [];
  /** Options of every agent call, for assertions (toolChoice, maxTokens). */
  readonly agentCalls: AgentStreamOptions[] = [];
  /** Sweep batch calls made, and the most calls that ran at once (KBC-030). */
  batchCalls = 0;
  maxActive = 0;
  /** When each agent call started (ms, before any delay): a stop must come before none. */
  readonly callStarts: number[] = [];
  /** The tool names the orchestrator (not a sweep batch) saw on its last call. */
  lastTools: string[] = [];
  /** The tool names of every orchestrator call, in order. */
  readonly toolsSeen: string[][] = [];
  /** The messages of every orchestrator call, in order. */
  readonly messagesSeen: (readonly AgentMessage[])[] = [];
  private active = 0;
  calls = 0;
  yielded = 0;

  constructor(private readonly options: StubLlmOptions = {}) {
    this.model = options.model ?? 'stub/model';
    this.billing = options.billing ?? 'per-token';
  }

  configured(): boolean {
    return this.options.configured ?? true;
  }

  maxOutputTokens(requested: number): number {
    return requested;
  }

  async price(): Promise<LlmPrice> {
    return this.options.price ?? { input: 1e-6, output: 1e-6 };
  }

  async balance(): Promise<number | null> {
    return this.options.balance === undefined ? 10 : this.options.balance;
  }

  async *stream(
    messages: readonly LlmMessage[],
    options: LlmStreamOptions,
  ): AsyncIterable<LlmChunk> {
    this.lastMessages = [...messages];
    this.calls += 1;
    const course = messages[0]?.content.startsWith(COURSE_READ_START)
      ? stubCourse(messages[1]?.content ?? '')
      : null;
    yield* this.words(
      course ?? this.options.answer ?? DEFAULT_ANSWER,
      messages,
      options,
    );
  }

  async *streamAgent(
    messages: readonly AgentMessage[],
    tools: readonly ToolDefinition[],
    options: AgentStreamOptions,
  ): AsyncIterable<AgentChunk> {
    this.callStarts.push(performance.now());
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      yield* this.agentReply(messages, tools, options);
    } finally {
      this.active -= 1;
    }
  }

  private async *agentReply(
    messages: readonly AgentMessage[],
    tools: readonly ToolDefinition[],
    options: AgentStreamOptions,
  ): AsyncIterable<AgentChunk> {
    const delay = this.options.callDelayMs ?? batchDelay(messages);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    await honorMarkers(questionOf(messages), options.signal);
    const reply = this.replyTo(messages, tools, options);
    if ('text' in reply) {
      yield* this.words(reply.text, messages, options);
      return;
    }
    if (reply.thought) yield* this.words(reply.thought, messages, options);
    for (const [index, call] of reply.toolCalls.entries())
      yield {
        type: 'tool_call',
        call: {
          id: `stub_${this.calls}_${index}`,
          name: call.name,
          arguments: JSON.stringify(call.arguments),
        },
      };
    yield {
      type: 'usage',
      usage: this.usage(messages, reply.toolCalls.length),
    };
  }

  /** Records the call and picks the reply: a sweep batch's, or the orchestrator's. */
  private replyTo(
    messages: readonly AgentMessage[],
    tools: readonly ToolDefinition[],
    options: AgentStreamOptions,
  ): StubReply {
    this.calls += 1;
    this.agentCalls.push(options);
    if (isBatch(messages)) {
      this.batchCalls += 1;
      const user = messages[1]?.content ?? '';
      return { text: (this.options.batchReply ?? defaultBatchReply)(user) };
    }
    this.lastMessages = [...messages];
    this.lastTools = tools.map((tool) => tool.name);
    this.toolsSeen.push(this.lastTools);
    this.messagesSeen.push(this.lastMessages);
    const canPlan = tools.some((tool) => tool.name === PLAN_SWEEP_TOOL);
    return this.reply(messages, { ...options, canPlan });
  }

  private reply(
    messages: AgentHistory,
    options: AgentStreamOptions & { readonly canPlan: boolean },
  ): StubReply {
    if (options.toolChoice === 'none')
      return { text: this.options.finalText ?? finalText(messages) };
    if (!this.options.script && options.canPlan)
      return planReply(messages[lastUserIndex(messages)]?.content ?? '');
    if (!this.options.script) return defaultReply(messages);
    return (
      this.options.script[callsInTurn(messages)] ?? {
        text: finalText(messages),
      }
    );
  }

  private async *words(
    text: string,
    messages: AgentHistory,
    options: LlmStreamOptions,
  ): AsyncIterable<LlmChunk> {
    const words = text.split(/(?<= )/);
    for (const word of words) {
      if (options.signal.aborted) return;
      if (this.options.tokenDelayMs)
        await new Promise((resolve) =>
          setTimeout(resolve, this.options.tokenDelayMs),
        );
      this.yielded += 1;
      yield { type: 'token', text: word };
    }
    yield { type: 'usage', usage: this.usage(messages, words.length) };
  }

  private usage(messages: AgentHistory, outputTokens: number) {
    const inputTokens = Math.ceil(
      messages.reduce((sum, m) => sum + m.content.length, 0) / 4,
    );
    return {
      inputTokens,
      outputTokens,
      usd: this.options.usdPerCall ?? (inputTokens + outputTokens) * 1e-6,
    };
  }
}
