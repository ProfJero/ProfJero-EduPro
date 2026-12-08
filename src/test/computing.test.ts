import { describe, expect, it } from 'vitest';
import { evaluate, GATES, truthTable } from '@/features/lab/computing/logic';
import { lessonProgram, showCell, trace } from '@/features/lab/computing/machine';
import { divisionSteps, nibbleGroups, nibbles, parse, placeValues } from '@/features/lab/computing/numbers';

describe('logic gates', () => {
  it('match every textbook truth table', () => {
    const q = (g: Parameters<typeof truthTable>[0]) => truthTable(g).map((r) => r.q).join('');
    expect(q('AND')).toBe('0001');
    expect(q('OR')).toBe('0111');
    expect(q('NOT')).toBe('10');
    expect(q('NAND')).toBe('1110');
    expect(q('NOR')).toBe('1000');
    expect(q('XOR')).toBe('0110');
    expect(evaluate('NOT', 1)).toBe(0);
  });
  it('labels only AND, OR and NOT as SHS 1 core', () => {
    expect(GATES.filter((g) => g.core).map((g) => g.id)).toEqual(['AND', 'OR', 'NOT']);
    expect(GATES.filter((g) => !g.core).map((g) => g.id)).toEqual(['NAND', 'NOR', 'XOR']);
  });
});

describe('Fetch–Decode–Execute–Store cycle (lesson program)', () => {
  const steps = trace(lessonProgram());
  const last = steps[steps.length - 1];
  it('stores 80 at address 103 and stops', () => {
    expect(showCell(lessonProgram()[103])).toBe('(empty)');
    expect(showCell(last.memory[103])).toBe('80');
    expect(last.stage).toBe('Done');
    expect(last.cpu.acc).toBe(80);
    expect(last.cpu.pc).toBe(103);
  });
  it('fetches each instruction through PC → MAR → MDR → CIR', () => {
    const fetches = steps.filter((s) => s.stage === 'Fetch' && s.active.includes('MAR'));
    expect(fetches.map((s) => s.cpu.mar)).toEqual([100, 101, 102]);
    const decoded = steps.filter((s) => s.stage === 'Decode').map((s) => s.cpu.cir);
    expect(decoded).toEqual(['LOAD 45', 'ADD 35', 'STORE 103']);
    expect(steps.some((s) => s.stage === 'Execute' && s.active.includes('ALU') && s.cpu.acc === 80)).toBe(true);
    expect(steps.filter((s) => s.stage === 'Store').every((s) => s.active.length > 0)).toBe(true);
  });
  it('does not change the original program (Reset works)', () => {
    const p = lessonProgram();
    trace(p);
    expect(showCell(p[103])).toBe('(empty)');
  });
});

describe('number converter', () => {
  it('converts with working', () => {
    expect(parse('80', 10)).toEqual({ value: 80 });
    expect(divisionSteps(80, 2).map((s) => s.digit).reverse().join('')).toBe('1010000');
    expect(divisionSteps(255, 16).map((s) => s.digit).reverse().join('')).toBe('FF');
    expect(divisionSteps(0, 2)).toHaveLength(1);
    expect(placeValues('1010', 2).map((r) => r.value)).toEqual([8, 0, 2, 0]);
    expect(nibbleGroups(0x2f).map((g) => `${g.bits}=${g.hex}`)).toEqual(['0010=2', '1111=F']);
    expect(nibbles(80)).toBe('0101 0000');
    expect(parse('ffff', 16)).toEqual({ value: 65535 });
  });
  it('explains bad input', () => {
    expect('error' in parse('102', 2)).toBe(true);
    expect('error' in parse('1G', 16)).toBe(true);
    expect('error' in parse('65536', 10)).toBe(true);
    expect('error' in parse('', 10)).toBe(true);
  });
});
