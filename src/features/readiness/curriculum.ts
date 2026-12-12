import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { call } from '@/features/challenges/api';

/** 3.4 · Curriculum tags (sub-strands) for questions and lessons, and the codes teachers use in CSV files. */

export type Subject = { id: string; code: string | null; title: string; framework: string };
export type CodeRow = { strand_id: string; strand_code: string | null; strand: string; sub_strand_id: string; sub_strand_code: string | null; sub_strand: string };
export type Tag = { id: string; code: string | null; title: string };
export type TagKind = 'question' | 'lesson';

/** Every subject in the approved curricula (about 50 rows), cached for the session. */
export function useSubjects(enabled = true) {
  return useQuery({
    queryKey: ['curriculum-subjects'], enabled, staleTime: Infinity,
    queryFn: async () => {
      const { data, error } = await supabase.from('curriculum_items')
        .select('id, code, title, curriculum_frameworks(name)').eq('kind', 'subject').order('title');
      if (error) throw error;
      return (data ?? []).map((r) => ({ id: r.id, code: r.code, title: r.title, framework: (r.curriculum_frameworks as unknown as { name: string } | null)?.name ?? '' })) as Subject[];
    },
  });
}

/** Strands and sub-strands of one subject, with their codes. */
export function useCurriculumCodes(subject: string | null) {
  return useQuery({
    queryKey: ['curriculum-codes', subject], enabled: Boolean(subject), staleTime: Infinity,
    queryFn: () => call<CodeRow[]>('curriculum_codes', { p_subject: subject }),
  });
}

/** "mathematics 1.1.1 · Real Number System" */
export const tagLabel = (t: { code: string | null; title: string }) => (t.code ? `${t.code} · ${t.title}` : t.title);

export const tagCurriculum = (kind: TagKind, ids: string[], item: string) =>
  call<{ added: number; already: number; full: number }>('tag_curriculum', { p_kind: kind, p_ids: ids, p_item: item });
export const untagCurriculum = (kind: TagKind, id: string, item: string) =>
  call<null>('untag_curriculum', { p_kind: kind, p_id: id, p_item: item });

/** The tags on some questions or lessons, keyed by their id. */
export async function fetchTags(kind: TagKind, ids: string[]): Promise<Record<string, Tag[]>> {
  const out: Record<string, Tag[]> = {};
  if (!ids.length) return out;
  const col = kind === 'question' ? 'question_id' : 'lesson_id';
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const { data, error } = kind === 'question'
      ? await supabase.from('question_curriculum_links').select('question_id, item_id, curriculum_items(code, title)').in('question_id', part)
      : await supabase.from('lesson_curriculum_links').select('lesson_id, item_id, curriculum_items(code, title)').in('lesson_id', part);
    if (error) throw error;
    for (const r of (data ?? []) as unknown as Record<string, unknown>[]) {
      const it = r.curriculum_items as { code: string | null; title: string } | null;
      (out[r[col] as string] ??= []).push({ id: r.item_id as string, code: it?.code ?? null, title: it?.title ?? '' });
    }
  }
  return out;
}

const esc = (s: string) => (/[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The codes file: one row per sub-strand. Saved with a BOM so Excel opens it as UTF-8. */
export function codesCsv(subject: Subject, rows: CodeRow[]): string {
  const lines = [['subject', 'strand_code', 'strand', 'sub_strand_code', 'sub_strand']];
  for (const r of rows) lines.push([subject.title, r.strand_code ?? '', r.strand, r.sub_strand_code ?? '', r.sub_strand]);
  return '﻿' + lines.map((l) => l.map(esc).join(',')).join('\r\n') + '\r\n';
}

export async function downloadCodes(subject: Subject) {
  const rows = await call<CodeRow[]>('curriculum_codes', { p_subject: subject.id });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([codesCsv(subject, rows)], { type: 'text/csv;charset=utf-8' }));
  a.download = `curriculum-codes-${(subject.code ?? subject.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return rows.length;
}

/** Readiness colours: green 70%+, amber 50–69%, red below 50%; grey until there are enough answers. */
export function band(correct: number, answered: number, min = 5): 'green' | 'amber' | 'red' | 'none' {
  if (answered < min) return 'none';
  const pct = (100 * correct) / answered;
  return pct >= 70 ? 'green' : pct >= 50 ? 'amber' : 'red';
}
