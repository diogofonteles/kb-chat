import { afterEach, describe, expect, it } from 'vitest';
import {
  forgetPositions,
  keepPosition,
  keptPosition,
} from './lesson-audio-positions.js';

describe('lesson audio positions (KBC-208 BR-3, BR-5)', () => {
  afterEach(() => localStorage.clear());

  it('each person resumes their own place; "Sair" clears only theirs', () => {
    keepPosition('ana@x.com', 'lesson:bio:glicolise', 61_000);
    keepPosition('ana@x.com.br', 'lesson:bio:glicolise', 5_000);
    expect(keptPosition('ana@x.com', 'lesson:bio:glicolise')).toBe(61_000);
    forgetPositions('ana@x.com');
    expect(keptPosition('ana@x.com', 'lesson:bio:glicolise')).toBe(0);
    expect(keptPosition('ana@x.com.br', 'lesson:bio:glicolise')).toBe(5_000);
  });
});
