/** Number base conversion with working, for SHS Computing (binary, denary, hexadecimal). */
export type Base = 2 | 10 | 16;
export const MAX = 65535;
const DIGITS = '0123456789ABCDEF';
export const BASE_NAME: Record<Base, string> = { 2: 'Binary', 10: 'Denary', 16: 'Hexadecimal' };

export function parse(input: string, base: Base): { value: number } | { error: string } {
  const s = input.trim().toUpperCase().replace(/\s+/g, '').replace(/^0X/, '');
  if (!s) return { error: 'Type a number.' };
  const allowed = DIGITS.slice(0, base);
  const bad = [...s].find((c) => !allowed.includes(c));
  if (bad) return { error: base === 2 ? `“${bad}” is not a binary digit — use only 0 and 1.` : base === 10 ? `“${bad}” is not a denary digit — use 0 to 9.` : `“${bad}” is not a hex digit — use 0–9 and A–F.` };
  const value = [...s].reduce((n, c) => n * base + allowed.indexOf(c), 0);
  if (value > MAX) return { error: `Please use a number from 0 to ${MAX.toLocaleString()} (${MAX.toString(2).length} bits).` };
  return { value };
}

export const format = (n: number, base: Base) => n.toString(base).toUpperCase();
/** Binary padded to whole bytes, in groups of 4, e.g. 0101 0000. */
export const nibbles = (n: number) => { const b = n.toString(2); const len = Math.max(8, Math.ceil(b.length / 8) * 8); return b.padStart(len, '0').replace(/(.{4})(?=.)/g, '$1 '); };

/** Repeated division: each row is dividend ÷ base = quotient remainder r (read remainders bottom-up). */
export function divisionSteps(n: number, base: 2 | 16): { dividend: number; quotient: number; remainder: number; digit: string }[] {
  const steps = [];
  let d = n;
  do {
    const q = Math.floor(d / base), r = d % base;
    steps.push({ dividend: d, quotient: q, remainder: r, digit: DIGITS[r] });
    d = q;
  } while (d > 0);
  return steps;
}

/** Place values: each digit × base^position, summed to give the denary value. */
export function placeValues(s: string, base: 2 | 16): { digit: string; place: number; value: number }[] {
  const t = s.toUpperCase();
  return [...t].map((c, i) => { const place = base ** (t.length - 1 - i); return { digit: c, place, value: DIGITS.indexOf(c) * place }; });
}

/** Binary ↔ hex by groups of 4 bits. */
export function nibbleGroups(n: number): { bits: string; hex: string }[] {
  const b = n.toString(2);
  const padded = b.padStart(Math.ceil(b.length / 4) * 4, '0');
  return (padded.match(/.{4}/g) ?? ['0000']).map((bits) => ({ bits, hex: DIGITS[parseInt(bits, 2)] }));
}
