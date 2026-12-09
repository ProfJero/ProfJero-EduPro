import { FEATURES } from '@/lib/features';
import { LIMIT_FEATURES } from './limitsRegistry';

/** details of an audit row written by the `platform_settings_audit` trigger (action `setting.change`). */
export type SettingChange = {
  op?: 'insert' | 'update' | 'delete';
  from?: unknown; to?: unknown;
  by?: 'user' | 'system'; by_name?: string | null; via?: string;
};

const short = (v: unknown): string => {
  if (v === true) return 'on';
  if (v === false) return 'off';
  if (v === null || v === undefined) return 'nothing';
  if (typeof v === 'string') return `“${v.length > 60 ? `${v.slice(0, 57)}…` : v}”`;
  if (typeof v === 'number') return v.toLocaleString('en-GB');
  const s = JSON.stringify(v);
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const tooLarge = (v: unknown) => obj(v).too_large_to_log === true;

/** Field-by-field differences of two objects, as "Label 20 → 10". */
function diff(from: Record<string, unknown>, to: Record<string, unknown>, label: (k: string) => string): string[] {
  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])];
  return keys.filter((k) => JSON.stringify(from[k]) !== JSON.stringify(to[k])).map((k) => `${label(k)} ${short(from[k])} → ${short(to[k])}`);
}

/** Who made the change, e.g. "Ama Admin" or "the system (postgres)". */
export function settingActor(d: SettingChange): string {
  if (d.by === 'system') return d.via ? `the system (${d.via})` : 'the system';
  return d.by_name?.trim() || 'an admin';
}

/** What changed, in plain English, e.g. "Quiz integrity switched on". */
export function settingWhat(key: string, d: SettingChange): string {
  if (d.op === 'delete') return `Setting ${key} removed`;
  if (key.startsWith('features.')) {
    const name = FEATURES[key.slice(9) as keyof typeof FEATURES]?.name ?? key.slice(9);
    if (d.op === 'insert') return `${name} switch added (${short(d.to)})`;
    return `${name} switched ${short(d.to)}`;
  }
  if (tooLarge(d.from) || tooLarge(d.to)) return `Setting ${key} changed (too long to show)`;
  if (key.startsWith('limits.')) {
    const f = LIMIT_FEATURES.find((x) => x.id === key.slice(7));
    const name = f?.name ?? key.slice(7);
    // An empty object means "use the defaults", so compare the values that actually apply.
    const from = { ...(f?.defaults ?? {}), ...obj(d.from) }; const to = { ...(f?.defaults ?? {}), ...obj(d.to) };
    const parts: string[] = [];
    if (from.enabled !== to.enabled) parts.push(`switched ${short(to.enabled)}`);
    delete from.enabled; delete to.enabled;
    const changes = diff(from, to, (k) => f?.fields.find((x) => x.key === k)?.label ?? k);
    if (changes.length) parts.push(`limits changed: ${changes.join('; ')}`);
    return `${name} ${parts.join(', ') || 'limits saved (same values)'}`;
  }
  if (key === 'integrity.defaults') {
    const changes = diff(obj(d.from), obj(d.to), (k) => k.replace(/_/g, ' '));
    return `Quiz integrity defaults changed${changes.length ? `: ${changes.join('; ')}` : ''}`;
  }
  if (d.op === 'insert') return `Setting ${key} added: ${short(d.to)}`;
  return `Setting ${key} changed: ${short(d.from)} → ${short(d.to)}`;
}

/** The full sentence for the Audit page, e.g. "Quiz integrity switched on by Ama Admin". */
export function settingSentence(key: string, d: SettingChange): string {
  return `${settingWhat(key, d)} by ${settingActor(d)}`;
}
