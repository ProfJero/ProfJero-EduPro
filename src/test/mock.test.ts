import { describe, it, expect } from 'vitest';
import { mockGrade, WASSCE_TEMPLATE } from '@/features/assessments/mock';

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
