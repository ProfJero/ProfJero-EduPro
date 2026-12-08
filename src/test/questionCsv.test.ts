import { describe, expect, it } from 'vitest';
import { convertRow, decodeCsv, detectDelimiter, normaliseType, parseQuestionCsv, templateCsv, TEMPLATE_ROWS } from '@/features/assessments/questionCsv';

const utf8 = (s: string) => new TextEncoder().encode(s);
/** Windows-1252 bytes for the characters these tests use (what Excel writes for "CSV (Comma delimited)"). */
function cp1252(s: string): Uint8Array {
  const map: Record<string, number> = { '’': 0x92, '‘': 0x91, '“': 0x93, '”': 0x94, '–': 0x96, '€': 0x80, '£': 0xa3, 'é': 0xe9, '°': 0xb0 };
  return new Uint8Array([...s].map((c) => map[c] ?? c.charCodeAt(0)));
}

describe('question CSV import (1.6)', () => {
  it('reads the template it offers, with no problems', () => {
    const r = parseQuestionCsv(utf8(templateCsv()), 200);
    expect(r.fileProblems).toEqual([]);
    expect(r.rows).toHaveLength(TEMPLATE_ROWS.length - 1);
    expect(r.rows.filter((x) => x.problems.length)).toEqual([]);
    expect(r.encoding).toBe('UTF-8');
    const ms = r.rows.find((x) => x.type === 'multiple_select')!.payload!;
    expect(ms.key).toEqual({ correct_index: [0, 2] });
    const tf = r.rows.find((x) => x.type === 'true_false')!.payload!;
    expect(tf.options).toEqual([{ label: 'True' }, { label: 'False' }]);
    expect(tf.key).toEqual({ correct_index: [1] });
    const m = r.rows.find((x) => x.type === 'matching')!.payload!;
    expect((m.data!.left as { text: string }[]).map((x) => x.text)).toEqual(['Kilobyte', 'Megabyte', 'Gigabyte']);
    expect((m.data!.right as { text: string }[])[0].text).toBe('1,024 bytes');
  });

  it('accepts semicolon-separated files and commas inside quoted question text', () => {
    const csv = 'type;question;option_a;option_b;correct;marks\r\nMultiple choice;"Which is bigger, 2 or 3?";2;3;B;1,5\r\n';
    expect(detectDelimiter(csv)).toBe(';');
    const r = parseQuestionCsv(utf8(csv), 200);
    expect(r.rows[0].problems).toEqual([]);
    expect(r.rows[0].prompt).toBe('Which is bigger, 2 or 3?');
    expect(r.rows[0].payload!.marks).toBe(1.5);
  });

  it('accepts comma-separated files with quoted commas, quotes and line breaks', () => {
    const csv = 'Type,Question,Option A,Option B,Correct\nmcq,"Pick ""yes"", then\nsubmit",yes,no,A\n';
    expect(detectDelimiter(csv)).toBe(',');
    const r = parseQuestionCsv(utf8(csv), 200);
    expect(r.rows[0].prompt).toBe('Pick "yes", then\nsubmit');
    expect(r.rows[0].problems).toEqual([]);
  });

  it('reads the older Windows encoding, so curly quotes and symbols come through', () => {
    const csv = 'type,question,correct\nShort answer,“What’s 5 °C – in °F?” costs £2 or €3; café,41\n';
    const bytes = cp1252(csv);
    expect(decodeCsv(bytes).encoding).toBe('Windows-1252');
    const r = parseQuestionCsv(bytes, 200);
    expect(r.rows[0].prompt).toBe('“What’s 5 °C – in °F?” costs £2 or €3; café');
    expect(r.encoding).toBe('Windows-1252');
  });

  it('reads UTF-8 with a byte-order mark (Excel "CSV UTF-8")', () => {
    const r = parseQuestionCsv(utf8('\uFEFFtype,question,correct\nEssay,Explain “why”.,\n'), 200);
    expect(r.rows[0].prompt).toBe('Explain “why”.');
    expect(r.rows[0].problems).toEqual([]);
  });

  it('names every problem with its spreadsheet row', () => {
    const csv = 'type,question,option_a,option_b,option_c,correct\nMultiple choice,Q1,a,b,,E\nPoem,Q2,,,,\nMultiple choice,,a,b,,A\nFill in the blank,Q4,,,,\nMultiple choice,Q5,a,b,c,A;B\n\nOrdering,Q7,only one,,,\n';
    const r = parseQuestionCsv(utf8(csv), 200);
    const by = Object.fromEntries(r.rows.map((x) => [x.row, x.problems.join(' | ')]));
    expect(by[2]).toContain('there is no option E');
    expect(by[3]).toContain('“Poem” is not a question type');
    expect(by[4]).toContain('the question is empty');
    expect(by[5]).toContain('at least one accepted answer');
    expect(by[6]).toContain('only one option can be correct');
    expect(by[8]).toContain('at least two items');
    expect(r.rows.every((x) => !x.payload)).toBe(true);
  });

  it('refuses files without the needed columns, and too many rows', () => {
    expect(parseQuestionCsv(utf8('name,score\nKofi,3\n'), 200).fileProblems[0]).toContain('“type” column');
    const many = 'type,question,correct\n' + Array.from({ length: 5 }, (_, i) => `Essay,Q${i},`).join('\n');
    expect(parseQuestionCsv(utf8(many), 3).fileProblems[0]).toContain('At most 3 questions');
  });

  it('knows the type names teachers use', () => {
    expect(normaliseType('MCQ')).toBe('multiple_choice');
    expect(normaliseType('True or false')).toBe('true_false');
    expect(normaliseType('fill_blank')).toBe('fill_blank');
    expect(normaliseType('Essay / long answer')).toBe('essay');
    expect(normaliseType('poem')).toBeNull();
    expect(convertRow({ type: 'tf', question: 'Water boils at 100 °C at sea level.', correct: 'true' }, 2).payload!.key).toEqual({ correct_index: [0] });
  });
});
