import { describe, expect, it } from 'vitest';
import type { NewCard } from '../../ports/study-cards.js';
import { firstSchedule } from '../../modules/study/study-schedule.js';
import { openStudyStore } from './sqlite-study-store.js';

const KEY = { person: 'p-1', topic: 'bioquimica' };
const OTHER = { person: 'p-2', topic: 'bioquimica' };
const AT = '2026-12-15T12:00:00.000Z';
const ANSWERS = {
  purpose: 'prova',
  deadline: '',
  start: '',
  materials: '',
  examDate: '',
};

const card = (over: Partial<NewCard> = {}): NewCard => ({
  node: 'glicolise',
  subject: 'Glicólise',
  kind: 'short',
  origin: 'lesson',
  originKey: 'lesson:glicolise:t:1',
  front: 'F',
  back: 'B',
  source: {
    id: 'raw/articles/apostila.md',
    title: 'Apostila',
    pages: { kind: 'page', from: 12, to: 12 },
  },
  docs: ['raw/articles/apostila.md'],
  ...over,
});

function withGoal() {
  const store = openStudyStore(':memory:');
  store.saveGoal(KEY, { answers: ANSWERS, card: ['a', 'b', 'c'] }, AT);
  const schedule = firstSchedule(new Date(AT));
  return { store, cards: store.cards, schedule };
}

describe('study cards in study.db (KBC-203)', () => {
  it('keeps a card once per origin, and an own card (no origin, no source) every time', () => {
    const { cards, schedule } = withGoal();
    expect(cards.add(KEY, [{ card: card(), schedule }])).toHaveLength(1);
    expect(cards.add(KEY, [{ card: card(), schedule }])).toEqual([]);
    const own = card({
      node: null,
      origin: 'own',
      originKey: null,
      source: null,
      docs: [],
    });
    cards.add(KEY, [{ card: own, schedule }]);
    const [kept] = cards.add(KEY, [{ card: own, schedule }]);
    expect(kept).toMatchObject({ node: null, source: null, docs: [] });
    expect(cards.count(KEY)).toBe(3);
  });

  it('refuses cards without a goal, and gives nothing to another person', () => {
    const { cards, schedule } = withGoal();
    expect(() => cards.add(OTHER, [{ card: card(), schedule }])).toThrow();
    const [mine] = cards.add(KEY, [{ card: card(), schedule }]);
    const id = mine?.id ?? 0;
    expect(cards.card(OTHER, id)).toBeNull();
    expect(cards.change(OTHER, id, { front: 'x' })).toBeNull();
    expect(cards.remove(OTHER, id)).toBe(false);
    expect(cards.all(OTHER)).toEqual([]);
    expect(cards.count(OTHER)).toBe(0);
    cards.capDue(OTHER, AT);
    expect(cards.card(KEY, id)?.front).toBe('F');
  });

  it('AC-5: a deleted card of a lesson is never made again; one of the person’s own just goes', () => {
    const { cards, schedule } = withGoal();
    const [kept] = cards.add(KEY, [{ card: card(), schedule }]);
    const [own] = cards.add(KEY, [
      { card: card({ originKey: null, origin: 'own' }), schedule },
    ]);
    expect(cards.remove(KEY, kept?.id ?? 0)).toBe(true);
    expect(cards.remove(KEY, own?.id ?? 0)).toBe(true);
    expect(cards.add(KEY, [{ card: card(), schedule }])).toEqual([]);
    expect(cards.count(KEY)).toBe(0);
  });

  it('edits, suspends, and the queue holds only what is due and not suspended, oldest first', () => {
    const { cards, schedule } = withGoal();
    const later = { ...schedule, due: '2026-12-20T00:00:00.000Z' };
    const [a, b, c] = cards.add(KEY, [
      { card: card({ originKey: 'a' }), schedule: later },
      { card: card({ originKey: 'b' }), schedule },
      { card: card({ originKey: 'c' }), schedule },
    ]);
    cards.change(KEY, c?.id ?? 0, { suspended: true, back: 'novo' });
    expect(cards.card(KEY, c?.id ?? 0)).toMatchObject({
      suspended: true,
      back: 'novo',
      front: 'F',
    });
    expect(cards.due(KEY, AT).map((one) => one.id)).toEqual([b?.id]);
    expect(
      cards.due(KEY, '2026-12-21T00:00:00.000Z').map((one) => one.id),
    ).toEqual([b?.id, a?.id]);
  });

  it('BR-6: no card stays due after the limit, its schedule following', () => {
    const { cards, schedule } = withGoal();
    const far = { ...schedule, due: '2027-02-01T00:00:00.000Z' };
    const [kept] = cards.add(KEY, [{ card: card(), schedule: far }]);
    cards.capDue(KEY, '2026-12-24T12:00:00.000Z');
    expect(cards.card(KEY, kept?.id ?? 0)?.schedule.due).toBe(
      '2026-12-24T12:00:00.000Z',
    );
  });

  it('a batch that fails keeps none of it', () => {
    const { cards, schedule } = withGoal();
    const broken = card({ originKey: 'x', front: undefined as never });
    expect(() =>
      cards.add(KEY, [
        { card: card({ originKey: 'ok' }), schedule },
        { card: broken, schedule },
      ]),
    ).toThrow();
    expect(cards.count(KEY)).toBe(0);
  });

  it('the goal deleted takes its cards with it', () => {
    const { store, cards, schedule } = withGoal();
    cards.add(KEY, [{ card: card(), schedule }]);
    store.deleteGoal(KEY);
    expect(cards.count(KEY)).toBe(0);
  });
});
