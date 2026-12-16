import type {
  AnswerSource,
  SavedResearchTurn,
  StudyErrorKind,
  StudyTutorAsk,
  StudyTutorDetour,
  StudyTutorStrategy,
  StudyTutorThread,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import type {
  StoredLesson,
  StudyKey,
  StudyStorePort,
} from '../../ports/study-store.js';
import type {
  NewTutorMessage,
  TutorCheck,
  TutorMessage,
  TutorState,
} from '../../ports/study-tutor.js';
import type { NewEvidence } from '../../ports/study-evidence.js';
import { parseActivities, parseCorrection } from './study-activities.js';
import { fold } from './study-map.js';
import { correctionQuestion } from './study-prompts.js';
import { runTurn, succeeded, type StudyTurn } from './study-turn.js';
import {
  STRATEGY_LABELS,
  checkQuestion,
  parseTutorReply,
  tutorQuestion,
  type TutorContext,
  type TutorReply,
} from './tutor-prompts.js';

/** What the tutor needs from the rest of study mode. */
export interface TutorHost {
  readonly store: StudyStorePort;
  readonly now: () => string;
  /** The kept lesson of a subject the person sees, citing only what they see; else NOT_FOUND. */
  readonly lesson: (
    key: StudyKey,
    node: string,
    view: LevelView,
  ) => Promise<StoredLesson>;
  /** The subject's prerequisites on the path that the person sees. */
  readonly prerequisites: (
    key: StudyKey,
    node: string,
    view: LevelView,
  ) => Promise<StudyTutorDetour[]>;
  readonly visible: (topic: string, doc: string, view: LevelView) => boolean;
  /** BR-4: the subject proved known passes on the path, so the next one unlocks. */
  readonly passed: (key: StudyKey, node: string) => void;
}

/** BR-1: the solution comes when asked or after this many hints. */
export const HINTS_BEFORE_SOLUTION = 2;
/** BR-4: an answer to a check question is right from this grade. */
export const CHECK_PASS = 0.75;
const MAX_CHECK = 3;
const MAX_SOURCES = 20;

const NOT_COVERED =
  'O acervo não cobre isso, então não vou inventar uma resposta. Tente perguntar de outro jeito ou sobre o que a aula trata.';
const HELD_SOLUTION =
  'Ainda não vou dar a solução. Volte ao exemplo resolvido da aula e confira o passo em que você travou; se quiser, peça a solução.';

const TRY_AGAIN =
  'Não consegui escrever a solução agora. Peça de novo em instantes.';

const BECAUSE: Readonly<Record<StudyErrorKind, string>> = {
  distraction: 'parece só um descuido, não falta de conceito',
  concept_gap: 'o erro mostra uma lacuna no conceito',
  transfer_failure: 'o conceito está aí, falta aplicá-lo a casos novos',
};

/** The tutor beside a lesson (KBC-204). */
export class StudyTutor {
  constructor(private readonly host: TutorHost) {}

  /** The subject's conversation, without what cites a source the person no longer sees (BR-5). */
  async thread(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): Promise<StudyTutorThread> {
    const lesson = await this.host.lesson(key, node, view);
    return this.threadOf(key, lesson, view);
  }

  /** One message of the person's, in the mode chosen (BR-6); an open check takes it as an answer. */
  async ask(
    key: StudyKey,
    target: { readonly node: string; readonly ask: StudyTutorAsk },
    turn: StudyTurn,
  ): Promise<StudyTutorThread> {
    const lesson = await this.host.lesson(key, target.node, turn.view);
    const state = this.host.store.tutor.state(key, target.node);
    // BR-6: an answer to an open check is the tutor's exercise, whatever mode was on screen.
    const person = this.message({
      role: 'person',
      mode: state.check ? 'tutor' : target.ask.mode,
      text: target.ask.text,
    });
    const step = await this.step(
      key,
      { lesson, state, ask: target.ask, person },
      turn,
    );
    this.save(key, target.node, { step, person, before: state });
    if (step.mastered) this.host.passed(key, target.node);
    return this.threadOf(key, lesson, turn.view);
  }

  /** One turn written at once, unless another tab moved the conversation meanwhile. */
  private save(
    key: StudyKey,
    node: string,
    turn: {
      readonly step: Step;
      readonly person: NewTutorMessage;
      readonly before: TutorState;
    },
  ): void {
    const { step } = turn;
    const saved = this.host.store.tutor.append(key, node, {
      messages: [turn.person, ...step.messages],
      state: step.state,
      before: turn.before,
      ...(step.mastered ? { mastered: step.mastered } : {}),
    });
    if (!saved)
      throw new AppError(
        'STUDY_TUTOR_CHANGED',
        'The conversation changed while the tutor answered',
      );
    if (step.fact)
      this.host.store.evidence.add(key, {
        node,
        ...step.fact,
        at: this.host.now(),
      });
  }

  /** BR-4: "Já sei isso" opens one to three questions, asked one at a time. */
  async know(
    key: StudyKey,
    node: string,
    turn: StudyTurn,
  ): Promise<StudyTutorThread> {
    const lesson = await this.host.lesson(key, node, turn.view);
    const done = succeeded(
      await runTurn(
        key.topic,
        checkQuestion({ name: lesson.name, lesson: lesson.body }),
        turn,
      ),
    );
    const questions = parseActivities(done.answer)
      .filter((one) => one.key)
      .slice(0, MAX_CHECK)
      .map((one) => ({ body: one.body, key: one.key }));
    if (!questions.length)
      throw new AppError('PROVIDER_UNAVAILABLE', 'The tutor wrote no check');
    const check = { questions, index: 0 };
    const state = this.host.store.tutor.state(key, node);
    this.host.store.tutor.append(key, node, {
      messages: [this.checkMessage(check, 'Vamos ver.')],
      state: { ...state, check },
    });
    return this.threadOf(key, lesson, turn.view);
  }

  private step(key: StudyKey, at: TutorAt, turn: StudyTurn): Promise<Step> {
    const { state } = at;
    if (state.check)
      return this.answerCheck(
        key,
        { lesson: at.lesson, check: state.check, person: at.person },
        turn,
      );
    return at.ask.mode === 'research'
      ? this.research(key, at, turn)
      : this.tutor(key, at, turn);
  }

  private async research(
    key: StudyKey,
    at: TutorAt,
    turn: StudyTurn,
  ): Promise<Step> {
    const done = succeeded(await runTurn(key.topic, at.person.text, turn));
    const sources = citable(done);
    const text = sources.length ? done.answer.trim() : NOT_COVERED;
    return {
      messages: [
        this.message({ role: 'tutor', mode: 'research', text, sources }),
      ],
      state: at.state,
    };
  }

  private async tutor(
    key: StudyKey,
    at: TutorAt,
    turn: StudyTurn,
  ): Promise<Step> {
    const solution = at.ask.solution || at.state.hints >= HINTS_BEFORE_SOLUTION;
    const prerequisites = await this.host.prerequisites(
      key,
      at.lesson.node,
      turn.view,
    );
    const history = this.visibleMessages(key, at.lesson.node, turn.view);
    const question = tutorQuestion(
      contextOf(at, { solution, prerequisites, history }),
    );
    const done = succeeded(await runTurn(key.topic, question, turn));
    return this.tutorStep({ at, solution, prerequisites }, done);
  }

  /** The rules the prompt alone cannot keep (BR-1, BR-3, BR-5), applied to the model's reply. */
  private tutorStep(
    turn: {
      readonly at: TutorAt;
      readonly solution: boolean;
      readonly prerequisites: readonly StudyTutorDetour[];
    },
    done: SavedResearchTurn,
  ): Step {
    const { state } = turn.at;
    const sources = sourcesOf(done, turn.at.lesson);
    if (!sources.length) return this.notCovered(state);
    const reply = held(parseTutorReply(done.answer), turn.solution);
    const move = moveOf(state, reply, {
      prerequisites: turn.prerequisites,
      asked: turn.at.ask.solution,
    });
    const { errorKind } = reply;
    const text = reply.held
      ? HELD_SOLUTION
      : reply.message || (turn.solution ? TRY_AGAIN : HELD_SOLUTION);
    return {
      messages: [this.say(text, { ...move, errorKind, sources })],
      state: stateAfter(state, { ...move, errorKind, right: reply.right }),
      ...factOf(reply, state.hints),
    };
  }

  private notCovered(state: TutorState): Step {
    return {
      messages: [this.say(NOT_COVERED)],
      state,
    };
  }

  /** BR-4: a wrong answer ends the check and nothing is marked (AC-6); all right, mastered (AC-5). */
  private async answerCheck(
    key: StudyKey,
    at: {
      readonly lesson: StoredLesson;
      readonly check: TutorCheck;
      readonly person: NewTutorMessage;
    },
    turn: StudyTurn,
  ): Promise<Step> {
    const question = at.check.questions[at.check.index];
    const state = this.host.store.tutor.state(key, at.lesson.node);
    if (!question) return this.checkOver(state);
    const graded = await this.grade(
      key,
      { lesson: at.lesson, question, answer: at.person.text },
      turn,
    );
    return graded.score >= CHECK_PASS
      ? this.checkPassed({ lesson: at.lesson, check: at.check, state, graded })
      : this.checkFailed(state, graded);
  }

  private checkOver(state: TutorState): Step {
    const text = 'A verificação já terminou; vamos continuar a aula.';
    return { messages: [this.say(text)], state: { ...state, check: null } };
  }

  private async grade(
    key: StudyKey,
    at: {
      readonly lesson: StoredLesson;
      readonly question: { readonly body: string; readonly key: string };
      readonly answer: string;
    },
    turn: StudyTurn,
  ): Promise<Graded> {
    const question = correctionQuestion({
      name: at.lesson.name,
      activity: at.question.body,
      key: at.question.key,
      answer: at.answer,
    });
    const done = succeeded(await runTurn(key.topic, question, turn));
    const read = done.interrupted ? null : parseCorrection(done.answer);
    if (!read)
      throw new AppError(
        'PROVIDER_UNAVAILABLE',
        'The tutor wrote no correction',
      );
    return { ...read, sources: citable(done) };
  }

  private checkPassed(at: {
    readonly lesson: StoredLesson;
    readonly check: TutorCheck;
    readonly state: TutorState;
    readonly graded: Graded;
  }): Step {
    const next = { ...at.check, index: at.check.index + 1 };
    if (next.index < next.questions.length)
      return {
        messages: [this.checkMessage(next, 'Certo.')],
        state: { ...at.state, check: next },
        fact: CHECK_RIGHT,
      };
    const text = `Certo. Você provou que já sabe ${at.lesson.name}: o assunto ficou marcado como dominado e o percurso seguiu para o próximo.`;
    return {
      messages: [
        this.say(text, { strategy: 'check', sources: at.graded.sources }),
      ],
      state: { ...at.state, check: null },
      mastered: this.host.now(),
      fact: CHECK_RIGHT,
    };
  }

  private checkFailed(state: TutorState, graded: Graded): Step {
    const text = `Essa não foi: ${graded.comment} O assunto não foi marcado como dominado; vamos continuar a aula.`;
    return {
      messages: [
        this.say(text, {
          strategy: 'check',
          errorKind: graded.errorKind,
          sources: graded.sources,
        }),
      ],
      state: { ...state, check: null },
      fact: { ...CHECK_RIGHT, right: false },
    };
  }

  private checkMessage(check: TutorCheck, lead: string): NewTutorMessage {
    const question = check.questions[check.index];
    const text = `${lead} Pergunta ${check.index + 1} de ${check.questions.length}:\n\n${question?.body ?? ''}`;
    return this.message({
      role: 'tutor',
      mode: 'tutor',
      text,
      strategy: 'check',
    });
  }

  private threadOf(
    key: StudyKey,
    lesson: StoredLesson,
    view: LevelView,
  ): StudyTutorThread {
    const state = this.host.store.tutor.state(key, lesson.node);
    return {
      node: lesson.node,
      name: lesson.name,
      messages: this.visibleMessages(key, lesson.node, view).map(
        ({ sources, ...rest }) => ({ ...rest, sources: [...sources] }),
      ),
      hints: state.hints,
      detour: state.detour,
      check: state.check
        ? {
            total: state.check.questions.length,
            current: state.check.index + 1,
          }
        : null,
      mastered: this.host.store.tutor.mastered(key).has(lesson.node),
    };
  }

  /** BR-5: a message citing a source above the person's level today is left out. */
  private visibleMessages(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): TutorMessage[] {
    return this.host.store.tutor
      .messages(key, node)
      .filter((one) =>
        one.sources.every((source) =>
          this.host.visible(key.topic, source.id, view),
        ),
      );
  }

  /** A message of the tutor's, in tutor mode. */
  private say(
    text: string,
    fields: Partial<NewTutorMessage> = {},
  ): NewTutorMessage {
    return this.message({ role: 'tutor', mode: 'tutor', text, ...fields });
  }

  private message(
    fields: Pick<NewTutorMessage, 'role' | 'mode' | 'text'> &
      Partial<NewTutorMessage>,
  ): NewTutorMessage {
    return {
      strategy: null,
      errorKind: null,
      reason: null,
      detour: null,
      sources: [],
      at: this.host.now(),
      ...fields,
    };
  }
}

const CHECK_RIGHT = { kind: 'check', right: true, support: 'alone' } as const;

/**
 * KBC-205 FR-1: an attempt judged right is evidence, with help when a hint came since the last
 * right one; a wrong attempt is a miss with help. Anything else proves nothing.
 */
function factOf(
  reply: { readonly right: boolean; readonly errorKind: unknown },
  hints: number,
): Pick<Step, 'fact'> {
  if (reply.right)
    return {
      fact: { kind: 'tutor', right: true, support: hints ? 'with' : 'alone' },
    };
  return reply.errorKind
    ? { fact: { kind: 'tutor', right: false, support: 'with' } }
    : {};
}

interface Step {
  readonly messages: readonly NewTutorMessage[];
  readonly state: TutorState;
  /** BR-4: when the check was passed, written with the turn. */
  readonly mastered?: string;
  /** KBC-205 FR-1: what the turn proved about the subject, once it is kept. */
  readonly fact?: Pick<NewEvidence, 'kind' | 'right' | 'support'>;
}

interface TutorAt {
  readonly lesson: StoredLesson;
  readonly state: TutorState;
  readonly ask: StudyTutorAsk;
  readonly person: NewTutorMessage;
}

interface Graded {
  readonly score: number;
  readonly comment: string;
  readonly errorKind: StudyErrorKind | null;
  readonly sources: AnswerSource[];
}

/** What one tutor turn is asked with (BR-1's solution, BR-2's prerequisites, the conversation). */
function contextOf(
  at: TutorAt,
  turn: {
    readonly solution: boolean;
    readonly prerequisites: readonly StudyTutorDetour[];
    readonly history: readonly TutorMessage[];
  },
): TutorContext {
  return {
    name: at.lesson.name,
    lesson: at.lesson.body,
    prerequisites: turn.prerequisites.map((one) => one.name),
    history: turn.history,
    message: at.person.text,
    solution: turn.solution,
    hints: at.state.hints,
    strategy: at.state.strategy,
    detour: at.state.detour,
  };
}

/** The sources the turn read and the person may see; none means the collection does not cover it. */
function citable(done: SavedResearchTurn): AnswerSource[] {
  return done.sources
    .filter((source): source is AnswerSource => !('restricted' in source))
    .slice(0, MAX_SOURCES);
}

/**
 * BR-5: the turn's own sources; with none, the lesson's when the reply cites it by number (the
 * lesson is in the request, so a grounded reply may not search again). Uncited, nothing.
 */
function sourcesOf(
  done: SavedResearchTurn,
  lesson: StoredLesson,
): AnswerSource[] {
  const found = citable(done);
  if (found.length || !CITED.test(done.answer)) return found;
  return lesson.sources.slice(0, MAX_SOURCES);
}

const CITED = /\[\d+(?:@[^\]]+)?\]/u;

/** BR-1: a solution the model wrote before it was due is held back: the message becomes a hint. */
function held(
  reply: TutorReply,
  solution: boolean,
): TutorReply & { readonly held: boolean } {
  // A reply without the format cannot be told from a solution: held back too.
  const early = reply.strategy === 'solution' || reply.strategy === null;
  if (solution || !early) return { ...reply, held: false };
  return { ...reply, strategy: 'hint', held: true };
}

/** BR-2: a detour opens only to a prerequisite on the path, and "fim" closes it. */
function detourAfter(
  open: StudyTutorDetour | null,
  reply: TutorReply,
  prerequisites: readonly StudyTutorDetour[],
): StudyTutorDetour | null {
  if (reply.detour === 'end') return null;
  if (reply.detour === null) return open;
  const wanted = fold(reply.detour);
  return prerequisites.find((one) => fold(one.name) === wanted) ?? open;
}

/** BR-2 and BR-3: the detour opened or closed, the strategy and why it changed. */
function moveOf(
  state: TutorState,
  reply: TutorReply,
  turn: {
    readonly prerequisites: readonly StudyTutorDetour[];
    /** The person asked for the solution (else two hints went by). */
    readonly asked: boolean;
  },
): {
  detour: StudyTutorDetour | null;
  strategy: StudyTutorStrategy | null;
  reason: string | null;
} {
  const detour = detourAfter(state.detour, reply, turn.prerequisites);
  const strategy =
    detour && detour !== state.detour ? 'detour' : reply.strategy;
  const reason = reasonFor(
    { before: state.strategy, after: strategy, asked: turn.asked },
    reply,
  );
  return { detour, strategy, reason };
}

/** Where the conversation stands after a tutor reply. */
function stateAfter(
  state: TutorState,
  reply: {
    readonly strategy: StudyTutorStrategy | null;
    readonly detour: StudyTutorDetour | null;
    readonly errorKind: StudyErrorKind | null;
    readonly right: boolean;
  },
): TutorState {
  return {
    hints: hintsAfter(state.hints, reply),
    strategy: reply.strategy ?? state.strategy,
    detour: reply.detour,
    check: null,
  };
}

/**
 * BR-1: a wrong attempt answered with a hint counts; the solution, or an attempt judged right
 * ("Tipo de erro: certo", or an answer with no error), starts the count over.
 */
function hintsAfter(
  hints: number,
  reply: {
    readonly strategy: StudyTutorStrategy | null;
    readonly errorKind: StudyErrorKind | null;
    readonly right: boolean;
  },
): number {
  const { strategy, errorKind } = reply;
  if (strategy === 'solution') return 0;
  if (errorKind !== null)
    return strategy === 'hint' || strategy === 'question' ? hints + 1 : hints;
  return reply.right || strategy === 'answer' ? 0 : hints;
}

/** BR-3: a change of strategy always says why; the model's sentence, else one from the error. */
function reasonFor(
  change: {
    readonly before: StudyTutorStrategy | null;
    readonly after: StudyTutorStrategy | null;
    readonly asked: boolean;
  },
  reply: TutorReply,
): string | null {
  const { before, after } = change;
  if (!before || !after || before === after) return null;
  if (reply.reason) return reply.reason;
  const why =
    after === 'solution'
      ? change.asked
        ? 'você pediu a solução'
        : 'já foram duas pistas'
      : reply.errorKind
        ? BECAUSE[reply.errorKind]
        : 'assim deve ficar mais claro';
  return `Mudei de ${STRATEGY_LABELS[before]} para ${STRATEGY_LABELS[after]} porque ${why}.`;
}
