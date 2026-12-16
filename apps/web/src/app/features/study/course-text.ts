import type { StudyDisciplineStatus } from '@kb-chat/contracts';

/** KBC-207: a discipline's status as the grid names it. */
export const STATUS_LABELS: Readonly<Record<StudyDisciplineStatus, string>> = {
  done: $localize`:@@course.status.done:Concluída`,
  current: $localize`:@@course.status.current:Cursando`,
  future: $localize`:@@course.status.future:Futura`,
};

export const DEADLINE_LABELS: Readonly<Record<'exam' | 'delivery', string>> = {
  exam: $localize`:@@course.deadline.exam:Prova`,
  delivery: $localize`:@@course.deadline.delivery:Entrega`,
};

export const WEIGHT_LABELS: readonly string[] = [
  $localize`:@@course.weight.1:Peso 1 (menos tempo)`,
  $localize`:@@course.weight.2:Peso 2`,
  $localize`:@@course.weight.3:Peso 3 (mais tempo)`,
];

/** Labels that name their discipline: the same control repeats for each one (WCAG 2.4.6). */
export const COURSE_LABELS = {
  kind: (name: string) =>
    $localize`:@@course.edit.deadlineKind:Tipo do prazo de ${name}:name:`,
  date: (name: string) =>
    $localize`:@@course.edit.deadlineDate:Data do prazo de ${name}:name:`,
  title: (name: string) =>
    $localize`:@@course.edit.deadlineTitle:Nome do prazo de ${name}:name: (opcional)`,
  removeDeadline: (name: string) =>
    $localize`:@@course.edit.removeDeadlineOf:Remover o prazo de ${name}:name:`,
  removeDiscipline: (name: string) =>
    $localize`:@@course.edit.removeDisciplineOf:Tirar da grade: ${name}:name:`,
  linkedTo: (name: string) =>
    $localize`:@@course.edit.linkedTo: (já ligado a ${name}:name:)`,
  review: (name: string) =>
    $localize`:@@course.grid.reviewOf:Revisar esta disciplina: ${name}:name:`,
};

/** A key for a discipline typed by hand: its name without accents, unique in the grid. */
export function keyFor(name: string, taken: ReadonlySet<string>): string {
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
  return key;
}

/** Today in the device's own calendar, as AAAA-MM-DD (the date input's minimum). */
export function todayOnDevice(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
