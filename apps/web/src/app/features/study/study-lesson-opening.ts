import type { PageSpan } from '@kb-chat/contracts';

/** A source of the lesson opened beside it, at the page it was cited (KBC-199). */
export interface LessonOpening {
  readonly id: string;
  readonly title: string;
  readonly pages: PageSpan | null;
}
