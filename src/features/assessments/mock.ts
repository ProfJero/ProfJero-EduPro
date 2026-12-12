/** 2.6 Mock exams: sections, the WASSCE-style template and the Mock grade. */
export type Section = { title: string; instructions: string; pool_size: number | null; best: number | null };
/** As a student sees it in an attempt: no pool size, plus how many questions they have in it. */
export type AttemptSection = { section: number; title: string; instructions: string; best: number | null; count: number };
export type SectionScore = { section: number; score: number; max: number };

/** WASSCE grade bands, labelled "Mock grade" (a practice guide, not an official WAEC grade). */
const BANDS: [number, string, string][] = [
  [75, 'A1', 'Excellent'], [70, 'B2', 'Very good'], [65, 'B3', 'Good'], [60, 'C4', 'Credit'], [55, 'C5', 'Credit'],
  [50, 'C6', 'Credit'], [45, 'D7', 'Pass'], [40, 'E8', 'Pass'], [0, 'F9', 'Fail'],
];
export function mockGrade(pct: number | null | undefined): { grade: string; label: string } | null {
  if (pct == null || Number.isNaN(Number(pct))) return null;
  const p = Math.max(0, Math.min(100, Number(pct)));
  const b = BANDS.find(([min]) => p >= min)!;
  return { grade: b[1], label: b[2] };
}

/** "New WASSCE-style mock": settings only, never questions. */
export const WASSCE_TEMPLATE = {
  kind: 'exam', mock: true, duration_minutes: 180, max_attempts: 1, results_visibility: 'manual' as const, show_correct_answers: true,
  instructions: 'This mock has two sections. Section A: answer all the objective questions. Section B: answer the number of theory questions stated; your best answers count. The timer starts when you begin and your paper is handed in automatically when time runs out.',
  sections: [
    // Instructions left blank are written from the numbers (see sectionInstructions), so they stay right when
    // the teacher changes them. A teacher can still type their own.
    { title: 'Section A: Objective', instructions: '', pool_size: 40, best: null },
    { title: 'Section B: Theory', instructions: '', pool_size: null, best: 4 },
  ] as Section[],
};

/** Instructions written from the settings: "Answer all 40 questions." / "Answer any 4 of the 6 questions. Your best 4 count."
 *  `count` is how many questions each student gets in the section. */
export function autoInstructions(count: number, best: number | null | undefined): string {
  const q = (n: number) => `${n} question${n === 1 ? '' : 's'}`;
  if (best && best < count) return `Answer any ${best} of the ${q(count)}. Your best ${best} count.`;
  return `Answer all ${q(count)}.`;
}
/** The teacher's own instructions, or the written ones when left blank. */
export const sectionInstructions = (s: { instructions?: string | null; best?: number | null }, count: number) =>
  (s.instructions ?? '').trim() || autoInstructions(count, s.best);

export const sectionLetter = (n: number) => String.fromCharCode(64 + n); // 1 → A
