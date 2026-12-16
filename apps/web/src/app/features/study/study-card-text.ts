import {
  STUDY_OPEN_KINDS,
  formatPages,
  type StudyGrade,
  type StudyReviewCard,
  type StudyReviewKind,
} from '@kb-chat/contracts';
import { renderAnswer } from '@features/answer/answer-format.js';

/** Citation markers ("[1@p.12]"): a card shows its source once, under "Ver fonte". */
const CITATIONS = /\s?\[\d+(?:@[^\]]+)?\]/gu;

/** A card's text as HTML, with its citation markers taken out. */
export const cardHtml = (text: string): string =>
  renderAnswer(text.replace(CITATIONS, ''));

export const isOpen = (card: StudyReviewCard): boolean =>
  STUDY_OPEN_KINDS.includes(card.kind);

export const KIND_LABELS: Record<StudyReviewKind, string> = {
  short: $localize`:@@review.kind.short:Pergunta curta`,
  cloze: $localize`:@@review.kind.cloze:Complete`,
  open: $localize`:@@review.kind.open:Pergunta aberta`,
  explain: $localize`:@@review.kind.explain:Explique`,
};

export const GRADE_LABELS: Record<StudyGrade, string> = {
  again: $localize`:@@review.grade.again:De novo`,
  hard: $localize`:@@review.grade.hard:Difícil`,
  good: $localize`:@@review.grade.good:Bom`,
  easy: $localize`:@@review.grade.easy:Fácil`,
};

/** "Ver fonte" with the document's title and page. */
export function sourceLabel(card: StudyReviewCard): string {
  const source = card.source;
  if (!source) return '';
  return source.pages
    ? `${source.title}, ${formatPages(source.pages)}`
    : source.title;
}
