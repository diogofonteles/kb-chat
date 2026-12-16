import type { StudyTutorMode, StudyTutorStrategy } from '@kb-chat/contracts';

/** What a tutor message does, as the panel labels it (KBC-204). */
export const STRATEGY_LABELS: Readonly<Record<StudyTutorStrategy, string>> = {
  hint: $localize`:@@study.tutor.hint:Pista`,
  question: $localize`:@@study.tutor.question:Pergunta`,
  explanation: $localize`:@@study.tutor.explanation:Explicação`,
  detour: $localize`:@@study.tutor.detour:Desvio`,
  cases: $localize`:@@study.tutor.cases:Casos variados`,
  solution: $localize`:@@study.tutor.solution:Solução`,
  answer: $localize`:@@study.tutor.answer:Resposta`,
  check: $localize`:@@study.tutor.check:Verificação`,
};

/** BR-6: the mode of each message is on the screen. */
export const MODE_LABELS: Readonly<Record<StudyTutorMode, string>> = {
  tutor: $localize`:@@study.tutor.modeTutor:Tutor`,
  research: $localize`:@@study.tutor.modeResearch:Pesquisa`,
};

export const STUDY_TUTOR_MODE_OPTIONS: readonly StudyTutorMode[] = [
  'tutor',
  'research',
];
