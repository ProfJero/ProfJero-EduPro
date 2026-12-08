/**
 * Fetch–Decode–Execute–Store cycle for a tiny teaching CPU (SHS Computing).
 * Matches the lesson slides: 100: LOAD 45 · 101: ADD 35 · 102: STORE 103 · 103: (empty) → 80 stored at 103.
 * LOAD and ADD use the number itself (immediate value); STORE writes the accumulator to an address.
 */
export type Op = 'LOAD' | 'ADD' | 'STORE' | 'HALT';
export type Cell = { op: Op; operand: number } | { data: number | null };
export type Memory = Record<number, Cell>;
export type Stage = 'Fetch' | 'Decode' | 'Execute' | 'Store' | 'Done';
export type Part = 'PC' | 'MAR' | 'MDR' | 'CIR' | 'ACC' | 'ALU' | 'CU' | 'address-bus' | 'data-bus' | 'control-bus' | 'memory';
export type CPU = { pc: number; mar: number | null; mdr: string | null; cir: string | null; acc: number | null; halted: boolean };
export type Micro = { stage: Stage; text: string; active: Part[]; cpu: CPU; memory: Memory; highlight?: number };

export const START = 100;
export function lessonProgram(): Memory {
  return { 100: { op: 'LOAD', operand: 45 }, 101: { op: 'ADD', operand: 35 }, 102: { op: 'STORE', operand: 103 }, 103: { data: null } };
}
export const showCell = (c?: Cell) => (!c ? '—' : 'op' in c ? (c.op === 'HALT' ? 'HALT' : `${c.op} ${c.operand}`) : c.data == null ? '(empty)' : String(c.data));

/** The whole run as a list of small steps, so the screen can move forwards, backwards or play. */
export function trace(initial: Memory, start = START, maxInstructions = 20): Micro[] {
  const memory: Memory = JSON.parse(JSON.stringify(initial)) as Memory;
  const cpu: CPU = { pc: start, mar: null, mdr: null, cir: null, acc: null, halted: false };
  const out: Micro[] = [];
  const push = (stage: Stage, text: string, active: Part[], highlight?: number) => out.push({ stage, text, active, cpu: { ...cpu }, memory: JSON.parse(JSON.stringify(memory)) as Memory, highlight });
  push('Fetch', `Ready. The program counter (PC) holds ${start}, the address of the first instruction.`, ['PC']);
  for (let n = 0; n < maxInstructions && !cpu.halted; n++) {
    // FETCH
    cpu.mar = cpu.pc;
    push('Fetch', `PC → MAR: the address ${cpu.mar} is copied into the memory address register and sent along the address bus.`, ['PC', 'MAR', 'address-bus'], cpu.mar);
    const cell = memory[cpu.mar];
    const word = showCell(cell);
    cpu.mdr = word;
    push('Fetch', `Memory → MDR: the control unit sends a read signal; the contents of address ${cpu.mar} (“${word}”) travel along the data bus into the memory data register.`, ['CU', 'control-bus', 'memory', 'data-bus', 'MDR'], cpu.mar);
    cpu.cir = word;
    cpu.pc += 1;
    push('Fetch', `MDR → CIR, and the PC goes up by 1 to ${cpu.pc}, ready for the next instruction.`, ['MDR', 'CIR', 'PC']);
    // DECODE
    if (!cell || !('op' in cell)) {
      push('Decode', `The control unit cannot decode “${word}” — it is data, not an instruction. The program stops.`, ['CU', 'CIR']);
      cpu.halted = true; break;
    }
    const meaning = cell.op === 'LOAD' ? `load the number ${cell.operand} into the accumulator` : cell.op === 'ADD' ? `add the number ${cell.operand} to the accumulator` : cell.op === 'STORE' ? `store the accumulator at address ${cell.operand}` : 'stop';
    push('Decode', `The control unit decodes “${word}”: ${meaning}.`, ['CU', 'CIR']);
    // EXECUTE / STORE
    if (cell.op === 'LOAD') {
      cpu.acc = cell.operand;
      push('Execute', `Execute: ${cell.operand} is placed in the accumulator (ACC = ${cpu.acc}).`, ['CU', 'ACC']);
    } else if (cell.op === 'ADD') {
      const before = cpu.acc ?? 0;
      cpu.acc = before + cell.operand;
      push('Execute', `Execute: the ALU adds ${before} + ${cell.operand} = ${cpu.acc}; the result goes back into the accumulator.`, ['CU', 'ALU', 'ACC']);
    } else if (cell.op === 'STORE') {
      cpu.mar = cell.operand;
      push('Store', `Store: the address ${cell.operand} goes into the MAR and along the address bus.`, ['CU', 'MAR', 'address-bus'], cell.operand);
      cpu.mdr = String(cpu.acc ?? 0);
      push('Store', `Store: the accumulator value ${cpu.acc ?? 0} goes into the MDR.`, ['ACC', 'MDR']);
      memory[cell.operand] = { data: cpu.acc ?? 0 };
      push('Store', `Store: the control unit sends a write signal; ${cpu.acc ?? 0} travels along the data bus and is saved at address ${cell.operand}.`, ['CU', 'control-bus', 'data-bus', 'memory'], cell.operand);
    } else {
      cpu.halted = true;
      push('Done', 'HALT: the program has finished.', ['CU']);
      break;
    }
    // Stop after the last instruction when the next cell is not an instruction.
    const next = memory[cpu.pc];
    if (!next || !('op' in next)) {
      cpu.halted = true;
      push('Done', `Finished: address ${cpu.pc} holds data, not an instruction, so the program ends. ${cell.op === 'STORE' ? `Address ${cell.operand} now holds ${cpu.acc}.` : ''}`.trim(), ['memory'], cell.op === 'STORE' ? cell.operand : undefined);
    }
  }
  return out;
}
