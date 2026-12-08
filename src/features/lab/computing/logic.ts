/** Logic gates for the Computing Lab (SHS 1: AND, OR, NOT; NAND, NOR, XOR are extension). */
export type Gate = 'AND' | 'OR' | 'NOT' | 'NAND' | 'NOR' | 'XOR';
export const GATES: { id: Gate; core: boolean; rule: string; boolean: string }[] = [
  { id: 'AND', core: true, rule: 'Output is 1 only when A and B are both 1.', boolean: 'Q = A · B' },
  { id: 'OR', core: true, rule: 'Output is 1 when A or B (or both) is 1.', boolean: 'Q = A + B' },
  { id: 'NOT', core: true, rule: 'Output is the opposite of the input.', boolean: 'Q = Ā' },
  { id: 'NAND', core: false, rule: 'NOT AND: output is 0 only when both inputs are 1.', boolean: 'Q = ¬(A · B)' },
  { id: 'NOR', core: false, rule: 'NOT OR: output is 1 only when both inputs are 0.', boolean: 'Q = ¬(A + B)' },
  { id: 'XOR', core: false, rule: 'Exclusive OR: output is 1 when the inputs are different.', boolean: 'Q = A ⊕ B' },
];
export const inputsFor = (g: Gate) => (g === 'NOT' ? 1 : 2);

export function evaluate(g: Gate, a: 0 | 1, b: 0 | 1 = 0): 0 | 1 {
  switch (g) {
    case 'AND': return (a & b) as 0 | 1;
    case 'OR': return (a | b) as 0 | 1;
    case 'NOT': return (a ? 0 : 1);
    case 'NAND': return (a & b ? 0 : 1);
    case 'NOR': return (a | b ? 0 : 1);
    case 'XOR': return (a ^ b) as 0 | 1;
  }
}

/** Rows of the truth table: [A, B?, Q]. */
export function truthTable(g: Gate): { a: 0 | 1; b?: 0 | 1; q: 0 | 1 }[] {
  if (inputsFor(g) === 1) return ([0, 1] as const).map((a) => ({ a, q: evaluate(g, a) }));
  const rows: { a: 0 | 1; b: 0 | 1; q: 0 | 1 }[] = [];
  for (const a of [0, 1] as const) for (const b of [0, 1] as const) rows.push({ a, b, q: evaluate(g, a, b) });
  return rows;
}
