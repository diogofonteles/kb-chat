import { describe, expect, it } from 'vitest';
import {
  studyCourseInputSchema,
  studyCoursePlanQuerySchema,
  studyDisciplineInputSchema,
} from './study-course.js';

const discipline = (key: string, over: object = {}) => ({
  key,
  name: key,
  semester: 1,
  status: 'done',
  ...over,
});

describe('study course (KBC-207)', () => {
  it('a grid with prerequisites among its own disciplines is kept, with defaults', () => {
    const course = studyCourseInputSchema.parse({
      semester: 4,
      disciplines: [
        discipline('bioquimica'),
        discipline('nutricao-clinica', {
          semester: 6,
          status: 'future',
          requires: ['bioquimica'],
        }),
      ],
    });
    expect(course.name).toBe('');
    expect(course.blocks).toEqual([]);
    expect(course.disciplines[1]).toMatchObject({
      requires: ['bioquimica'],
      topic: null,
      weight: 1,
      deadlines: [],
    });
  });

  it('refuses a repeated key, an unknown prerequisite and one that requires itself', () => {
    for (const disciplines of [
      [discipline('a'), discipline('a')],
      [discipline('a', { requires: ['b'] })],
      [discipline('a', { requires: ['a'] })],
      [discipline('a', { topic: 'bio' }), discipline('b', { topic: 'bio' })],
    ])
      expect(
        studyCourseInputSchema.safeParse({ semester: 1, disciplines }).success,
      ).toBe(false);
  });

  it('refuses a weight out of 1 to 3, a bad date, a bad key and an empty name', () => {
    for (const over of [
      { weight: 0 },
      { weight: 4 },
      { deadlines: [{ kind: 'exam', date: '20/12/2026' }] },
      { deadlines: [{ kind: 'exam', date: '2026-13-01' }] },
      { deadlines: [{ kind: 'exam', date: '2026-02-31' }] },
      { key: 'Bio Química' },
      { name: '  ' },
    ])
      expect(
        studyDisciplineInputSchema.safeParse(discipline('a', over)).success,
      ).toBe(false);
  });

  it('the plan across goals takes a session length and a device', () => {
    expect(studyCoursePlanQuerySchema.parse({ minutes: '30' })).toEqual({
      minutes: 30,
      device: 'desktop',
    });
    expect(studyCoursePlanQuerySchema.safeParse({ minutes: '7' }).success).toBe(
      false,
    );
  });
});
