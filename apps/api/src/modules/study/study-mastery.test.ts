import { describe, expect, it } from 'vitest';
import type { StoredEvidence } from '../../ports/study-evidence.js';
import {
  externalGoal,
  fragileOf,
  masteryOf,
  reached,
} from './study-mastery.js';

const fact = (over: Partial<StoredEvidence>): StoredEvidence => ({
  node: 'enzimas',
  kind: 'activity',
  right: true,
  support: 'alone',
  at: '2026-12-15T10:00:00.000Z',
  note: null,
  ...over,
});

describe('mastery (KBC-205)', () => {
  it('AC-1: right alone on one day is building; on another day it is autonomous', () => {
    const sameDay = [
      fact({ at: '2026-12-15T09:00:00.000Z' }),
      fact({ at: '2026-12-15T21:00:00.000Z' }),
    ];
    expect(masteryOf(sameDay, null)).toBe('building');
    expect(
      masteryOf([...sameDay, fact({ at: '2026-12-16T08:00:00.000Z' })], null),
    ).toBe('autonomous');
  });

  it("BR-2: the day is the app calendar's: one evening across midnight UTC is one day", () => {
    // 20:30 and 21:30 in Recife are 23:30Z and 00:30Z.
    const evening = [
      fact({ at: '2026-12-15T23:30:00.000Z' }),
      fact({ at: '2026-12-16T00:30:00.000Z' }),
    ];
    expect(masteryOf(evening, null)).toBe('building');
  });

  it('BR-1: a subject proved known that solves a new case is transferred', () => {
    expect(masteryOf([fact({ support: 'transfer' })], 'diagnostic')).toBe(
      'transferred',
    );
    expect(masteryOf([], 'tutor')).toBe('autonomous');
  });

  it('BR-1: right only with help stays building, nothing right is new', () => {
    expect(
      masteryOf(
        [
          fact({ support: 'with', at: '2026-12-14T10:00:00.000Z' }),
          fact({ support: 'with' }),
        ],
        null,
      ),
    ).toBe('building');
    expect(masteryOf([fact({ right: false })], null)).toBe('new');
    expect(masteryOf([], null)).toBe('new');
  });

  it('BR-1: autonomous and a new case solved with the choice explained is transferred', () => {
    expect(
      masteryOf(
        [
          fact({ at: '2026-12-14T10:00:00.000Z' }),
          fact({ support: 'transfer' }),
        ],
        null,
      ),
    ).toBe('transferred');
  });

  it('BR-5: a later wrong answer never takes the state down', () => {
    expect(
      masteryOf(
        [
          fact({ at: '2026-12-14T10:00:00.000Z' }),
          fact({}),
          fact({ right: false, at: '2027-03-01T10:00:00.000Z' }),
        ],
        null,
      ),
    ).toBe('autonomous');
  });

  it('BR-3: a subject proved known by the diagnostic or the tutor counts as autonomous', () => {
    expect(masteryOf([], 'diagnostic')).toBe('autonomous');
    expect(reached('autonomous')).toBe(true);
    expect(reached('building')).toBe(false);
  });

  it('BR-3: a wrong diagnostic answer is fragile until something right comes after', () => {
    const missed = fact({ kind: 'diagnostic', right: false });
    expect(fragileOf([missed])).toBe(true);
    expect(fragileOf([missed, fact({})])).toBe(false);
    expect(fragileOf([fact({})])).toBe(false);
  });

  it('BR-6: a goal of a practice done outside is told apart from one the AI can watch', () => {
    expect(
      externalGoal('Vou conseguir executar dosagem de glicose no laboratório'),
    ).toBe(true);
    expect(externalGoal('Vou conseguir atender um paciente diabético')).toBe(
      true,
    );
    expect(
      externalGoal('Vou conseguir explicar Glicólise com as minhas palavras'),
    ).toBe(false);
  });
});
