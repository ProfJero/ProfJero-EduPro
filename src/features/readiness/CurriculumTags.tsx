import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { Button, useToast } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { CurriculumPicker } from './CurriculumPicker';
import { fetchTags, tagCurriculum, tagLabel, untagCurriculum, type Tag, type TagKind } from './curriculum';

/** Curriculum tags on one question or lesson: chips with remove, and "Add a sub-strand" (at most 3). */
export function CurriculumTags({ kind, id }: { kind: TagKind; id: string }) {
  const { on } = useFeature('readiness');
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['curriculum-tags', kind, id];
  const tags = useQuery({ queryKey: key, enabled: on, queryFn: async () => (await fetchTags(kind, [id]))[id] ?? [] });
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState<Tag | null>(null);
  const [busy, setBusy] = useState(false);
  if (!on) return null;
  const list = tags.data ?? [];
  const add = async () => {
    if (!pick) return;
    setBusy(true);
    try {
      const r = await tagCurriculum(kind, [id], pick.id);
      if (r.full) toast.error('At most 3 curriculum tags');
      await qc.invalidateQueries({ queryKey: key });
      setAdding(false); setPick(null);
    } catch (e) { toast.error('Not tagged', errorMessage(e)); } finally { setBusy(false); }
  };
  const remove = async (t: Tag) => {
    try { await untagCurriculum(kind, id, t.id); await qc.invalidateQueries({ queryKey: key }); }
    catch (e) { toast.error('Not removed', errorMessage(e)); }
  };
  return (
    <div className="space-y-2" data-testid="curriculum-tags">
      <p className="text-sm font-semibold">Curriculum <span className="font-normal text-ink-500">· up to 3 sub-strands, for Readiness</span></p>
      <div className="flex flex-wrap gap-1.5">
        {list.map((t) => (
          <span key={t.id} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-800 ring-1 ring-inset ring-brand-100" data-testid="curriculum-tag">
            {tagLabel(t)}
            <button type="button" aria-label={`Remove ${t.code ?? t.title}`} className="rounded-full p-0.5 hover:bg-brand-100" onClick={() => void remove(t)}><X className="h-3 w-3" /></button>
          </span>
        ))}
        {!list.length && !tags.isLoading && <span className="text-xs text-ink-500">Not tagged yet</span>}
      </div>
      {adding ? (
        <div className="space-y-2 rounded-xl border border-ink-200 p-3">
          <CurriculumPicker compact value={pick?.id ?? null} onPick={setPick} />
          <div className="flex gap-2">
            <Button size="sm" disabled={!pick} loading={busy} onClick={() => void add()} data-testid="tag-add">Add tag</Button>
            <Button size="sm" variant="ghost" onClick={() => { setAdding(false); setPick(null); }}>Cancel</Button>
          </div>
        </div>
      ) : list.length < 3 && (
        <Button size="sm" variant="ghost" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)} data-testid="tag-open">Add a sub-strand</Button>
      )}
    </div>
  );
}
