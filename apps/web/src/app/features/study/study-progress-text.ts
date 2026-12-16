import type {
  StudyEvidence,
  StudyEvidenceKind,
  StudyKnownFrom,
  StudyMastery,
} from '@kb-chat/contracts';

/** BR-1: the states as the panel names them. */
export const MASTERY_LABELS: Readonly<Record<StudyMastery, string>> = {
  new: $localize`:@@study.mastery.new:Novo`,
  building: $localize`:@@study.mastery.building:Em construção`,
  autonomous: $localize`:@@study.mastery.autonomous:Autônomo`,
  transferred: $localize`:@@study.mastery.transferred:Transferido`,
};

/** What each state means, for the panel's legend. */
export const MASTERY_HINTS: Readonly<Record<StudyMastery, string>> = {
  new: $localize`:@@study.mastery.newHint:ainda sem acerto`,
  building: $localize`:@@study.mastery.buildingHint:acerta com apoio`,
  autonomous: $localize`:@@study.mastery.autonomousHint:acerta sozinho em dias diferentes`,
  transferred: $localize`:@@study.mastery.transferredHint:resolve caso novo e explica a escolha`,
};

export const KNOWN_LABELS: Readonly<Record<StudyKnownFrom, string>> = {
  diagnostic: $localize`:@@study.known.diagnostic:já sei, pelo diagnóstico`,
  tutor: $localize`:@@study.known.tutor:já sei, provado com o tutor`,
  path: $localize`:@@study.known.path:já sei, marcado no percurso`,
};

const EVIDENCE_LABELS: Readonly<Record<StudyEvidenceKind, string>> = {
  activity: $localize`:@@study.evidence.activity:exercício`,
  card: $localize`:@@study.evidence.card:cartão`,
  tutor: $localize`:@@study.evidence.tutor:tutor`,
  check: $localize`:@@study.evidence.check:verificação "já sei"`,
  diagnostic: $localize`:@@study.evidence.diagnostic:diagnóstico`,
  external: $localize`:@@study.evidence.external:registro seu`,
};

const DAY = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
});

/** "exercício certo, sozinho, em 15/12". */
export function evidenceText(evidence: StudyEvidence): string {
  const kind = EVIDENCE_LABELS[evidence.kind];
  const result = evidence.right
    ? $localize`:@@study.evidence.right:certo`
    : $localize`:@@study.evidence.wrong:errado`;
  const support =
    evidence.support === 'with'
      ? $localize`:@@study.evidence.with:com apoio`
      : evidence.support === 'transfer'
        ? $localize`:@@study.evidence.transfer:em caso novo`
        : $localize`:@@study.evidence.alone:sozinho`;
  const day = DAY.format(new Date(evidence.at));
  return $localize`:@@study.evidence.line:${kind}:kind: ${result}:result:, ${support}:support:, em ${day}:day:`;
}

export const dayOf = (at: string): string => DAY.format(new Date(at));
