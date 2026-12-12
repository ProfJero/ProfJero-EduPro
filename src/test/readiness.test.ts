import { describe, expect, it } from 'vitest';
import { checkCurriculum, convertRow, curriculumCodes, parseQuestionCsv, templateCsv } from '@/features/assessments/questionCsv';
import { band, codesCsv } from '@/features/readiness/curriculum';

const enc = (s: string) => new TextEncoder().encode(s);

describe('3.4 CSV curriculum column', () => {
  it('reads sub-strand codes (up to 3, separated by |) and accepts header variants', () => {
    const f = parseQuestionCsv(enc('Type,Question,A,B,Correct,Curriculum\nMCQ,What is 2+2?,4,5,A,mathematics 1.1.1 | mathematics  1.1.2\nMCQ,No code,x,y,B,\n'), 200);
    expect(f.fileProblems).toEqual([]);
    expect(f.rows[0].payload?.curriculum).toEqual(['mathematics 1.1.1', 'mathematics 1.1.2']);
    expect(f.rows[1].payload?.curriculum).toBeUndefined();
    expect(curriculumCodes(f.rows)).toEqual(['mathematics 1.1.1', 'mathematics 1.1.2']);
    const sub = parseQuestionCsv(enc('type;question;a;b;correct;sub_strand\nMCQ;Q;x;y;A;ict 1.1.1\n'), 200);
    expect(sub.rows[0].payload?.curriculum).toEqual(['ict 1.1.1']);
  });
  it('more than 3 codes is a problem on that row', () => {
    const r = convertRow({ type: 'mcq', question: 'Q', option_a: 'x', option_b: 'y', correct: 'A', curriculum: 'a|b|c|d' }, 2);
    expect(r.problems).toContain('at most 3 curriculum codes (separate them with |)');
  });
  it('unknown, shared and switched-off codes become row problems; good rows stay ready', () => {
    const rows = parseQuestionCsv(enc('type,question,a,b,correct,curriculum\nMCQ,One,x,y,A,good 1.1.1\nMCQ,Two,x,y,A,nope 9\nMCQ,Three,x,y,A,twice 1.1\nMCQ,Four,x,y,A,\n'), 200).rows;
    const found = [{ code: 'good 1.1.1', matches: 1 }, { code: 'nope 9', matches: 0 }, { code: 'twice 1.1', matches: 2 }];
    const checked = checkCurriculum(rows, found, true);
    expect(checked[0].problems).toEqual([]);
    expect(checked[0].payload).toBeDefined();
    expect(checked[1].problems[0]).toMatch(/was not found/);
    expect(checked[1].payload).toBeUndefined();
    expect(checked[2].problems[0]).toMatch(/more than one curriculum/);
    expect(checked[3].problems).toEqual([]);
    const off = checkCurriculum(rows, null, false);
    expect(off[0].problems[0]).toMatch(/not switched on/);
    expect(off[3].problems).toEqual([]);
  });
  it('the template has an empty curriculum column, so it still imports as it is', () => {
    const f = parseQuestionCsv(enc(templateCsv()), 200);
    expect(f.fileProblems).toEqual([]);
    expect(f.rows.every((r) => !r.problems.length && !r.payload?.curriculum)).toBe(true);
    expect(templateCsv().split('\r\n')[0]).toMatch(/,curriculum$/);
  });
});

describe('3.4 codes file and colours', () => {
  it('writes one row per sub-strand with codes, quoting where needed', () => {
    const csv = codesCsv({ id: 's', code: 'SHS-maths', title: 'Mathematics', framework: 'SHS' }, [
      { strand_id: 'a', strand_code: 'mathematics 1.1', strand: 'Strand 1: Numbers, for life', sub_strand_id: 'b', sub_strand_code: 'mathematics 1.1.1', sub_strand: 'Real numbers' },
    ]);
    expect(csv.startsWith('﻿subject,strand_code,strand,sub_strand_code,sub_strand\r\n')).toBe(true);
    expect(csv).toContain('Mathematics,mathematics 1.1,"Strand 1: Numbers, for life",mathematics 1.1.1,Real numbers');
  });
  it('green 70%+, amber 50–69%, red below 50%, grey under 5 answers', () => {
    expect(band(7, 10)).toBe('green');
    expect(band(5, 10)).toBe('amber');
    expect(band(69, 100)).toBe('amber');
    expect(band(4, 10)).toBe('red');
    expect(band(4, 4)).toBe('none');
  });
});
