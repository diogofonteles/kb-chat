import { describe, expect, it } from 'vitest';
import {
  EMPTY_TUTOR_STATE,
  type NewTutorMessage,
} from '../../ports/study-tutor.js';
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

const message = (over: Partial<NewTutorMessage> = {}): NewTutorMessage => ({
  role: 'tutor',
  mode: 'tutor',
  text: 'Pista [1@p.12].',
  strategy: 'hint',
  errorKind: 'distraction',
  reason: null,
  detour: null,
  sources: [{ n: 1, id: 'raw/articles/apostila.md', title: 'Apostila' }],
  at: AT,
  ...over,
});

const STATE = {
  hints: 1,
  strategy: 'hint' as const,
  detour: { node: 'enzimas', name: 'Enzimas' },
  check: { questions: [{ body: 'Q', key: 'K' }], index: 0 },
};

function withGoal() {
  const store = openStudyStore(':memory:');
  store.saveGoal(KEY, { answers: ANSWERS, card: ['a', 'b', 'c'] }, AT);
  return store;
}

describe('SqliteStudyTutor (KBC-204)', () => {
  it('writes nothing when the state moved since it was read, and marks mastered in the same write', () => {
    const { tutor } = withGoal();
    tutor.append(KEY, 'glicolise', { messages: [], state: STATE });
    const before = tutor.state(KEY, 'glicolise');
    tutor.append(KEY, 'glicolise', {
      messages: [],
      state: { ...STATE, check: null },
    });
    const stale = tutor.append(KEY, 'glicolise', {
      messages: [message()],
      state: { ...STATE, check: null },
      before,
      mastered: AT,
    });
    expect(stale).toBe(false);
    expect(tutor.messages(KEY, 'glicolise')).toHaveLength(0);
    expect(tutor.mastered(KEY).has('glicolise')).toBe(false);
    const fresh = tutor.append(KEY, 'glicolise', {
      messages: [message()],
      state: EMPTY_TUTOR_STATE,
      before: tutor.state(KEY, 'glicolise'),
      mastered: AT,
    });
    expect(fresh).toBe(true);
    expect(tutor.messages(KEY, 'glicolise')).toHaveLength(1);
    expect(tutor.mastered(KEY).has('glicolise')).toBe(true);
  });

  it('keeps the messages in order with the state, per subject', () => {
    const { tutor } = withGoal();
    tutor.append(KEY, 'glicolise', {
      messages: [message({ role: 'person', strategy: null }), message()],
      state: STATE,
    });
    tutor.append(KEY, 'lipidios', {
      messages: [message()],
      state: EMPTY_TUTOR_STATE,
    });
    const kept = tutor.messages(KEY, 'glicolise');
    expect(kept.map((one) => one.role)).toEqual(['person', 'tutor']);
    expect(kept[1]).toMatchObject({ strategy: 'hint', sources: [{ n: 1 }] });
    expect(tutor.state(KEY, 'glicolise')).toEqual(STATE);
    expect(tutor.messages(KEY, 'lipidios')).toHaveLength(1);
  });

  it('a new state replaces the old one', () => {
    const { tutor } = withGoal();
    tutor.append(KEY, 'glicolise', { messages: [], state: STATE });
    tutor.append(KEY, 'glicolise', { messages: [], state: EMPTY_TUTOR_STATE });
    expect(tutor.state(KEY, 'glicolise')).toEqual(EMPTY_TUTOR_STATE);
  });

  it('another person sees nothing, and nothing is kept without a goal', () => {
    const { tutor } = withGoal();
    tutor.append(KEY, 'glicolise', { messages: [message()], state: STATE });
    tutor.append(OTHER, 'glicolise', { messages: [message()], state: STATE });
    tutor.master(OTHER, 'glicolise', AT);
    expect(tutor.messages(OTHER, 'glicolise')).toEqual([]);
    expect(tutor.state(OTHER, 'glicolise')).toEqual(EMPTY_TUTOR_STATE);
    expect(tutor.mastered(OTHER).size).toBe(0);
  });

  it('a subject proved known is kept once', () => {
    const { tutor } = withGoal();
    tutor.master(KEY, 'glicolise', AT);
    tutor.master(KEY, 'glicolise', '2026-12-16T12:00:00.000Z');
    expect([...tutor.mastered(KEY)]).toEqual(['glicolise']);
  });

  it('a failed write keeps nothing', () => {
    const { tutor } = withGoal();
    const bad = { ...message(), text: 1n } as unknown as NewTutorMessage;
    expect(() =>
      tutor.append(KEY, 'glicolise', {
        messages: [message(), bad],
        state: STATE,
      }),
    ).toThrow();
    expect(tutor.messages(KEY, 'glicolise')).toEqual([]);
    expect(tutor.state(KEY, 'glicolise')).toEqual(EMPTY_TUTOR_STATE);
  });
});
