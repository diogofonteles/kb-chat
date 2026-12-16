import type { StudyKnownFrom, StudyMastery } from '@kb-chat/contracts';
import type { StoredEvidence } from '../../ports/study-evidence.js';
import { APP_TIME_ZONE } from '../../app-calendar.js';

/**
 * KBC-205 BR-1, BR-2, BR-5: a subject's state from its evidence. It rises only with evidence,
 * "autonomous" needs right answers alone on two different days, and nothing makes it fall with
 * time (forgetting shows as a review due, KBC-203). A state set by hand wins and is said so.
 */
export function masteryOf(
  evidence: readonly StoredEvidence[],
  known: StudyKnownFrom | null,
): StudyMastery {
  const right = evidence.filter((one) => one.right);
  const alone = right.filter((one) => one.support !== 'with');
  const days = new Set(alone.map((one) => dayOf(one.at)));
  const transfer = right.some((one) => one.support === 'transfer');
  if (days.size >= 2 || known) return transfer ? 'transferred' : 'autonomous';
  return right.length ? 'building' : 'new';
}

/** BR-3: the diagnostic found it wrong, and nothing right came after. */
export function fragileOf(evidence: readonly StoredEvidence[]): boolean {
  const missed = evidence.findLastIndex(
    (one) => one.kind === 'diagnostic' && !one.right,
  );
  return missed >= 0 && !evidence.slice(missed).some((one) => one.right);
}

/** A right answer: the correction's grade at or above this (as KBC-204's check). */
export const RIGHT_SCORE = 0.75;

/** The app's calendar day (KBC-061): 21:30 and 22:30 in Recife are one evening, not two days. */
const LOCAL_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Two answers count as two days when their calendar days differ in the app's zone. */
const dayOf = (at: string): string => LOCAL_DAY.format(new Date(at));

/** At or above "autonomous": the subject counts in the goal's fraction (BR-4). */
export const reached = (mastery: StudyMastery): boolean =>
  mastery === 'autonomous' || mastery === 'transferred';

/**
 * BR-6: a goal line that asks for a practice the AI does not watch (a lab, a clinic, attending
 * someone): its evidence has to come from outside.
 */
export function externalGoal(text: string): boolean {
  const folded = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return EXTERNAL.some((re) => re.test(folded));
}

const EXTERNAL: readonly RegExp[] = [
  /\blaborato/u,
  /\bbancada\b/u,
  /\bclinic/u,
  /\bpaciente/u,
  /\batend(er|imento)\b/u,
  /\bexecutar\b/u,
  /\brealizar\b/u,
  /\bmanusear\b/u,
  /\boperar\b/u,
  /\bem campo\b/u,
  /\bna pratica\b/u,
];
