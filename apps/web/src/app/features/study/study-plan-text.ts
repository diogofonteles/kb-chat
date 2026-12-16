import type {
  StudyDevice,
  StudyPlanKind,
  StudyPlanReason,
} from '@kb-chat/contracts';

/** BR-4: the formats as the plan names them. */
export const PLAN_KIND_LABELS: Readonly<Record<StudyPlanKind, string>> = {
  cards: $localize`:@@study.plan.kind.cards:Revisão de cartões`,
  quick: $localize`:@@study.plan.kind.quick:Pergunta rápida`,
  short_lesson: $localize`:@@study.plan.kind.shortLesson:Aula curta`,
  exercise: $localize`:@@study.plan.kind.exercise:Exercício`,
  lesson: $localize`:@@study.plan.kind.lesson:Aula completa`,
  interleaved: $localize`:@@study.plan.kind.interleaved:Lista intercalada`,
  case: $localize`:@@study.plan.kind.case:Caso`,
};

/** BR-3: why this activity, now. */
export const PLAN_REASONS: Readonly<Record<StudyPlanReason, string>> = {
  reviews_due: $localize`:@@study.plan.reason.reviews:Há cartões vencidos: revisar primeiro segura o que você já aprendeu.`,
  exam_close: $localize`:@@study.plan.reason.exam:A prova está perto: vem o próximo assunto dela.`,
  goal_weight: $localize`:@@study.plan.reason.weight:É da meta a que você deu mais peso.`,
  next_on_path: $localize`:@@study.plan.reason.path:É o próximo assunto liberado do seu percurso.`,
  nothing_left: $localize`:@@study.plan.reason.nothing:Nada pendente.`,
};

export const DEVICE_LABELS: Readonly<Record<StudyDevice, string>> = {
  phone: $localize`:@@study.plan.device.phone:Celular`,
  desktop: $localize`:@@study.plan.device.desktop:Computador`,
};

/** 0 = domingo, as the API counts days. */
export const DAY_LABELS: readonly string[] = [
  $localize`:@@study.plan.day.sun:Dom`,
  $localize`:@@study.plan.day.mon:Seg`,
  $localize`:@@study.plan.day.tue:Ter`,
  $localize`:@@study.plan.day.wed:Qua`,
  $localize`:@@study.plan.day.thu:Qui`,
  $localize`:@@study.plan.day.fri:Sex`,
  $localize`:@@study.plan.day.sat:Sáb`,
];

/** BR-2: the device the page is on: a touch screen or a narrow one is a phone. */
export function detectedDevice(): StudyDevice {
  if (typeof window === 'undefined' || !window.matchMedia) return 'desktop';
  return window.matchMedia('(pointer: coarse)').matches ||
    window.matchMedia('(max-width: 767px)').matches
    ? 'phone'
    : 'desktop';
}
