import { describe, it, expect } from 'vitest';
import { autoInstructions, mockGrade, sectionInstructions, WASSCE_TEMPLATE } from '@/features/assessments/mock';
import { offlineLabel } from '@/features/assessments/integrity';

describe('Mock grade (WASSCE bands)', () => {
  it('maps the band edges', () => {
    const cases: [number, string][] = [[100, 'A1'], [75, 'A1'], [74.99, 'B2'], [70, 'B2'], [65, 'B3'], [60, 'C4'], [55, 'C5'], [50, 'C6'], [49.9, 'D7'], [45, 'D7'], [40, 'E8'], [39.99, 'F9'], [0, 'F9']];
    for (const [p, g] of cases) expect(mockGrade(p)?.grade, String(p)).toBe(g);
  });
  it('is empty without a percentage and clamps odd values', () => {
    expect(mockGrade(null)).toBeNull();
    expect(mockGrade(undefined)).toBeNull();
    expect(mockGrade(120)?.grade).toBe('A1');
    expect(mockGrade(-5)?.grade).toBe('F9');
  });
  it('the template holds settings only: two sections, a strict timer, no questions', () => {
    expect(WASSCE_TEMPLATE.sections.map((s) => [s.pool_size, s.best])).toEqual([[40, null], [null, 4]]);
    expect(WASSCE_TEMPLATE).not.toHaveProperty('questions');
    expect(WASSCE_TEMPLATE.max_attempts).toBe(1);
  });
});

describe('section instructions written from the settings', () => {
  it('says how many to answer, and stays right when the numbers change', () => {
    expect(autoInstructions(40, null)).toBe('Answer all 40 questions.');
    expect(autoInstructions(1, null)).toBe('Answer all 1 question.');
    expect(autoInstructions(6, 4)).toBe('Answer any 4 of the 6 questions. Your best 4 count.');
    expect(autoInstructions(4, 4)).toBe('Answer all 4 questions.');
  });
  it('uses the teacher’s own words when given', () => {
    expect(sectionInstructions({ instructions: '  Use a pen.  ', best: 2 }, 5)).toBe('Use a pen.');
    expect(sectionInstructions({ instructions: '', best: 2 }, 5)).toBe('Answer any 2 of the 5 questions. Your best 2 count.');
  });
});

describe('network issue labels', () => {
  it('shows seconds under a minute, minutes from a minute on', () => {
    expect(offlineLabel(12)).toBe('Network issue, 12 s offline');
    expect(offlineLabel(59)).toBe('Network issue, 59 s offline');
    expect(offlineLabel(60)).toBe('Network issue, 1 min offline');
    expect(offlineLabel(361)).toBe('Network issue, 7 min offline');
  });
});
