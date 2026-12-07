/* Small polyfills for older iPhones (iOS 14–15.3) and older Android browsers.
   Imported first in main.tsx. Keep this tiny: only APIs our code or our
   libraries call that Safari 14 lacks. */
type AnyArr = { at?: unknown; findLast?: unknown; findLastIndex?: unknown };

function at(this: ArrayLike<unknown>, n: number) {
  const len = this.length;
  let i = Math.trunc(n) || 0;
  if (i < 0) i += len;
  return i < 0 || i >= len ? undefined : (this as unknown as unknown[])[i];
}
for (const proto of [Array.prototype, String.prototype] as unknown as AnyArr[]) {
  if (!proto.at) Object.defineProperty(proto, 'at', { value: at, writable: true, configurable: true });
}
if (!(Array.prototype as unknown as AnyArr).findLast) {
  Object.defineProperty(Array.prototype, 'findLast', {
    value: function <T>(this: T[], fn: (v: T, i: number, a: T[]) => unknown) { for (let i = this.length - 1; i >= 0; i--) if (fn(this[i], i, this)) return this[i]; return undefined; },
    writable: true, configurable: true,
  });
  Object.defineProperty(Array.prototype, 'findLastIndex', {
    value: function <T>(this: T[], fn: (v: T, i: number, a: T[]) => unknown) { for (let i = this.length - 1; i >= 0; i--) if (fn(this[i], i, this)) return i; return -1; },
    writable: true, configurable: true,
  });
}
if (!(Object as unknown as { hasOwn?: unknown }).hasOwn) {
  Object.defineProperty(Object, 'hasOwn', { value: (o: object, k: PropertyKey) => Object.prototype.hasOwnProperty.call(o, k), writable: true, configurable: true });
}
if (typeof globalThis.structuredClone !== 'function') {
  // Enough for plain data (our only use); functions, Maps and Dates are not preserved.
  (globalThis as unknown as { structuredClone: (v: unknown) => unknown }).structuredClone = (v: unknown) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
}
if (typeof crypto !== 'undefined' && typeof crypto.randomUUID !== 'function' && typeof crypto.getRandomValues === 'function') {
  Object.defineProperty(crypto, 'randomUUID', {
    value: () => {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` as `${string}-${string}-${string}-${string}-${string}`;
    },
    writable: true, configurable: true,
  });
}
export {};
