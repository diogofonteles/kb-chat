import type {
  StudyEvidence,
  StudyMastery,
  StudySupport,
  StudyEvidenceKind,
} from '@kb-chat/contracts';
import type { StudyKey } from './study-store.js';

/** One fact about a subject (KBC-205 FR-1), or about a goal line for an external record (BR-6). */
export interface NewEvidence {
  /** The subject's node, or `goal:<line>` for a record of a goal line. */
  readonly node: string;
  readonly kind: StudyEvidenceKind;
  readonly right: boolean;
  readonly support: StudySupport;
  readonly at: string;
  readonly note?: string;
}

export interface StoredEvidence extends StudyEvidence {
  readonly node: string;
}

/** A question of the initial diagnostic, its key and subject kept on the server (FR-2). */
export interface DiagnosticQuestion {
  readonly node: string;
  readonly name: string;
  readonly body: string;
  readonly key: string;
}

export interface StoredDiagnostic {
  readonly questions: readonly DiagnosticQuestion[];
  readonly index: number;
  /** Per subject, the answers graded so far. */
  /** Per subject: right and wrong answers, and whether the last one was right (BR-3). */
  readonly results: Readonly<
    Record<string, { right: number; wrong: number; last: boolean }>
  >;
}

export interface StudyEvidencePort {
  /** Appended, never changed (BR-5): a state never falls by time. */
  add(key: StudyKey, evidence: NewEvidence): void;
  all(key: StudyKey): StoredEvidence[];
  /** BR-5: the person's own state for a subject; null clears it. */
  adjust(key: StudyKey, node: string, mastery: StudyMastery | null): void;
  adjustments(key: StudyKey): ReadonlyMap<string, StudyMastery>;
  diagnostic(key: StudyKey): StoredDiagnostic | null;
  /** With `before`, written only if the stored diagnostic still is `before`; false then. */
  saveDiagnostic(
    key: StudyKey,
    diagnostic: StoredDiagnostic,
    before?: StoredDiagnostic | null,
  ): boolean;
}
