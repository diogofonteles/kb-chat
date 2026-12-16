import type { AnswerSource } from '@kb-chat/contracts';
import { describe, expect, it } from 'vitest';
import {
  MAX_LESSON_CARDS,
  cardFromError,
  cardsFromLesson,
  examDeadline,
  examLimit,
  firstSchedule,
  gradeOf,
  minutesOf,
  nextSchedule,
} from './study-schedule.js';

const NOW = new Date('2026-12-15T12:00:00.000Z');
const SOURCE: AnswerSource = {
  n: 1,
  id: 'raw/articles/apostila.md',
  title: 'Apostila',
  pages: [
    { at: 'p.12', kind: 'page', from: 12, to: 12 },
    { at: 'p.13', kind: 'page', from: 13, to: 13 },
  ],
};

describe('spaced review schedule (KBC-203)', () => {
  it('AC-2: a third "good" gives the date ts-fsrs gives, with its default parameters', () => {
    let schedule = firstSchedule(NOW);
    let now = NOW;
    const dues: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      schedule = nextSchedule(schedule, 'good', { now, examDate: null });
      dues.push(schedule.due);
      now = new Date(schedule.due);
    }
    expect(dues).toEqual([
      '2026-12-15T12:10:00.000Z',
      '2026-12-17T12:10:00.000Z',
      '2026-12-28T12:10:00.000Z',
    ]);
    expect(schedule.reps).toBe(3);
  });

  it('AC-4, BR-6: with the exam in 10 days, no card is due after the day before it', () => {
    const examDate = '2026-12-25';
    let schedule = firstSchedule(NOW);
    let now = NOW;
    // Every review made before the exam leaves the next one no later than the exam's start.
    let reviews = 0;
    while (now.toISOString() < '2026-12-25T00:00:00.000Z') {
      schedule = nextSchedule(schedule, 'easy', { now, examDate });
      expect(schedule.due <= '2026-12-25T00:00:00.000Z').toBe(true);
      expect(schedule.due > now.toISOString()).toBe(true);
      now = new Date(schedule.due);
      reviews += 1;
    }
    expect(reviews).toBeGreaterThan(2);
    expect(examLimit(examDate, NOW)).toBe('2026-12-24T12:00:00.000Z');
  });

  it('BR-6: an exam already gone, or none, sets no limit; past noon of the eve, the exam’s day is the limit', () => {
    expect(examLimit('2026-12-01', NOW)).toBeNull();
    expect(examLimit(null, NOW)).toBeNull();
    expect(examLimit('2026-12-16', new Date('2026-12-15T20:00:00.000Z'))).toBe(
      '2026-12-16T00:00:00.000Z',
    );
  });

  it('BR-6 (review R1): a card graded the evening before the exam leaves today’s queue', () => {
    const now = new Date('2026-12-24T15:00:00.000Z');
    const graded = nextSchedule(firstSchedule(now), 'easy', {
      now,
      examDate: '2026-12-25',
    });
    expect(graded.due > now.toISOString()).toBe(true);
    expect(graded.due <= '2026-12-25T00:00:00.000Z').toBe(true);
  });

  it('BR-6 (review R2): an exam saved hours before it brings cards to now, not to its day', () => {
    const now = new Date('2026-12-24T20:00:00.000Z');
    expect(examDeadline('2026-12-25', now)).toBe(now.toISOString());
    expect(examDeadline('2026-12-25', NOW)).toBe('2026-12-24T12:00:00.000Z');
    expect(examDeadline(null, NOW)).toBeNull();
  });

  it('BR-3: the tutor’s score suggests a grade', () => {
    expect([0, 0.5, 0.8, 1].map(gradeOf)).toEqual([
      'again',
      'hard',
      'good',
      'easy',
    ]);
  });

  it('BR-5: about 20 s a card graded, a minute one written', () => {
    expect(minutesOf(['short', 'cloze', 'short'])).toBe(1);
    expect(minutesOf(['open', 'explain', 'short'])).toBe(3);
    expect(minutesOf([])).toBe(0);
  });

  it('BR-1, BR-2, BR-4: up to 8 cards from a lesson, the key behind and its source with the page', () => {
    const activities = [
      { id: 0, kind: 'explanation' as const, body: 'Texto', key: '' },
      {
        id: 1,
        kind: 'worked_example' as const,
        body: 'Saldo: 4 − 2 = 2 ATP.',
        key: '',
      },
      ...Array.from({ length: 10 }, (_, at) => ({
        id: at + 2,
        kind: 'open_exercise' as const,
        body: `Pergunta ${at}?`,
        key: `Resposta ${at} [1@p.13]`,
      })),
    ];
    const cards = cardsFromLesson({
      node: 'glicolise',
      name: 'Glicólise',
      createdAt: '2026-12-15T00:00:00.000Z',
      activities,
      sources: [SOURCE],
    });
    expect(cards).toHaveLength(MAX_LESSON_CARDS);
    expect(cards[0]).toMatchObject({
      kind: 'explain',
      front: 'Explique com suas palavras: Saldo: 4 − 2 = 2 ATP.',
      originKey: 'lesson:glicolise:2026-12-15T00:00:00.000Z:1',
    });
    expect(cards[1]).toMatchObject({
      kind: 'open',
      back: 'Resposta 0 [1@p.13]',
      source: {
        id: SOURCE.id,
        title: 'Apostila',
        pages: { kind: 'page', from: 13, to: 13 },
      },
    });
  });

  it('BR-1: a corrected error comes back with the key and the comment', () => {
    const card = cardFromError({
      node: 'glicolise',
      subject: 'Glicólise',
      activity: { id: 3, kind: 'open_exercise', body: 'Saldo?', key: '2 ATP' },
      comment: 'Faltou o investimento [1@p.12].',
      sources: [SOURCE],
      lesson: { createdAt: '2026-12-15T00:00:00.000Z', sources: [SOURCE] },
    });
    expect(card).toMatchObject({
      origin: 'error',
      originKey: 'error:glicolise:2026-12-15T00:00:00.000Z:3',
      docs: [SOURCE.id],
      back: '2 ATP\n\nFaltou o investimento [1@p.12].',
      source: { pages: { from: 12 } },
    });
  });
});
