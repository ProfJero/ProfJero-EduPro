import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Tags, X } from 'lucide-react';
import { Alert, Button, Card, CardBody, EmptyState, Field, LoadingBlock, PageHeader, Select, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { useMyBanks } from '@/features/assessments/QuestionBanks';
import { useManagedCourses } from '@/features/teachers/queries';
import { CurriculumPicker, DownloadCodes } from './CurriculumPicker';
import { fetchTags, tagCurriculum, tagLabel, untagCurriculum, type Tag, type TagKind } from './curriculum';

type Row = { id: string; text: string; sub?: string };

/** /teach/curriculum-tags (3.4): tag many questions or lessons with one sub-strand at a time. */
export function CurriculumTagsPage() {
  const { on, loading } = useFeature('readiness');
  const toast = useToast();
  const qc = useQueryClient();
  const banks = useMyBanks();
  const courses = useManagedCourses();
  const [kind, setKind] = useState<TagKind>('question');
  const [source, setSource] = useState('');
  const [onlyUntagged, setOnlyUntagged] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [tag, setTag] = useState<Tag | null>(null);
  const [busy, setBusy] = useState(false);

  const items = useQuery({
    queryKey: ['tag-items', kind, source], enabled: on && Boolean(source),
    queryFn: async () => {
      const rows: Row[] = kind === 'question'
        ? (unwrap(await supabase.from('questions').select('id, prompt, type').eq('bank_id', source).order('created_at').limit(500)) as { id: string; prompt: string; type: string }[])
            .map((q) => ({ id: q.id, text: q.prompt, sub: q.type.replace(/_/g, ' ') }))
        : (unwrap(await supabase.from('lessons').select('id, title, position, status').eq('course_id', source).order('position').limit(500)) as { id: string; title: string; status: string }[])
            .map((l) => ({ id: l.id, text: l.title, sub: l.status }));
      const tags = await fetchTags(kind, rows.map((r) => r.id));
      return { rows, tags };
    },
  });
  const rows = useMemo(() => (items.data?.rows ?? []).filter((r) => !onlyUntagged || !(items.data?.tags[r.id]?.length)), [items.data, onlyUntagged]);
  const untagged = (items.data?.rows ?? []).filter((r) => !(items.data?.tags[r.id]?.length)).length;

  if (loading) return <LoadingBlock />;
  if (!on) return <EmptyState icon={<Tags className="h-6 w-6" />} title="Curriculum tags are coming soon" />;

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const apply = async () => {
    if (!tag || !picked.size) return;
    setBusy(true);
    try {
      const r = await tagCurriculum(kind, [...picked], tag.id);
      toast.success(`Tagged ${r.added} ${kind === 'question' ? 'question' : 'lesson'}${r.added === 1 ? '' : 's'}`,
        [r.already && `${r.already} already had it`, r.full && `${r.full} already had 3 tags`].filter(Boolean).join(' · ') || tagLabel(tag));
      setPicked(new Set());
      await qc.invalidateQueries({ queryKey: ['tag-items', kind, source] });
    } catch (e) { toast.error('Not tagged', errorMessage(e)); } finally { setBusy(false); }
  };
  const remove = async (id: string, t: Tag) => {
    try { await untagCurriculum(kind, id, t.id); await qc.invalidateQueries({ queryKey: ['tag-items', kind, source] }); }
    catch (e) { toast.error('Not removed', errorMessage(e)); }
  };

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Readiness" title="Curriculum tags"
        description="Tag questions and lessons with curriculum sub-strands, so students and classes see readiness by strand. Up to 3 tags each; the strand follows from the sub-strand." />
      <Card><CardBody><DownloadCodes /><p className="mt-2 text-xs text-ink-500">Put these codes in the optional <b>curriculum</b> column of a question CSV file, so imported questions arrive tagged.</p></CardBody></Card>
      <Card><CardBody className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tag">
            <Select value={kind} onChange={(e) => { setKind(e.target.value as TagKind); setSource(''); setPicked(new Set()); }} data-testid="tag-kind">
              <option value="question">Questions in a question bank</option>
              <option value="lesson">Lessons in a course</option>
            </Select>
          </Field>
          <Field label={kind === 'question' ? 'Question bank' : 'Course'}>
            <Select value={source} onChange={(e) => { setSource(e.target.value); setPicked(new Set()); }} data-testid="tag-source">
              <option value="">Choose…</option>
              {kind === 'question'
                ? (banks.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.title}</option>)
                : (courses.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </Select>
          </Field>
        </div>
        {source && (
          <>
            <div className="rounded-xl bg-ink-50 p-3">
              <p className="mb-2 text-sm font-semibold">Sub-strand to add</p>
              <CurriculumPicker compact value={tag?.id ?? null} onPick={setTag} />
              <Button className="mt-3" disabled={!tag || !picked.size} loading={busy} onClick={() => void apply()} data-testid="tag-apply">
                {picked.size ? `Apply to ${picked.size} selected` : 'Tick items below'}
              </Button>
            </div>
            {items.isLoading ? <LoadingBlock /> : items.error ? <Alert tone="error">{errorMessage(items.error)}</Alert> : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <label className="inline-flex items-center gap-2"><input type="checkbox" checked={onlyUntagged} onChange={(e) => setOnlyUntagged(e.target.checked)} data-testid="tag-untagged" />Not tagged yet ({untagged})</label>
                  <span className="flex gap-3">
                    <button type="button" className="font-semibold text-brand-700" onClick={() => setPicked(new Set(rows.map((r) => r.id)))} data-testid="tag-select-all">Select all {rows.length}</button>
                    {picked.size > 0 && <button type="button" className="text-ink-600" onClick={() => setPicked(new Set())}>Clear</button>}
                  </span>
                </div>
                {!rows.length && <p className="text-sm text-ink-500">Nothing here{onlyUntagged ? ' without a tag' : ''}.</p>}
                <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200">
                  {rows.map((r) => (
                    <li key={r.id} className="flex gap-3 px-3 py-2.5" data-testid="tag-row">
                      <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" aria-label={`Select ${r.text.slice(0, 60)}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 break-words text-sm">{r.text}</p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {r.sub && <span className="text-xs capitalize text-ink-500">{r.sub}</span>}
                          {(items.data?.tags[r.id] ?? []).map((t) => (
                            <span key={t.id} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-800" data-testid="curriculum-tag">
                              {tagLabel(t)}
                              <button type="button" aria-label={`Remove ${t.code ?? t.title}`} onClick={() => void remove(r.id, t)}><X className="h-3 w-3" /></button>
                            </span>
                          ))}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </CardBody></Card>
    </div>
  );
}
