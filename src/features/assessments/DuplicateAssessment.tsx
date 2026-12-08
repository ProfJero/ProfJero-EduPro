import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { Alert, Button, Dialog, Field, Input, LoadingBlock, useToast } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/utils';
import { useTeachingTargets } from './TeacherAssessments';

type Source = { id: string; title: string; course_id: string | null; class_id: string | null };

/** 1.6 · Copy an assessment's settings and questions to one or more classes or courses (the same one too, for a resit).
 *  Each copy is a draft with no dates; attempts and results stay with the original. One request per copy. */
export function DuplicateAssessmentDialog({ source, onClose }: { source: Source | null; onClose: () => void }) {
  const targets = useTeachingTargets();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; label: string }[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const here = source ? (source.class_id ? `class:${source.class_id}` : `course:${source.course_id}`) : '';
  const name = title || (source ? `${source.title} (copy)` : '');
  const close = () => { setTitle(''); setPicked([]); setDone(null); setFailed(null); onClose(); };
  const toggle = (v: string) => setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]));
  const label = (v: string) => targets.options.find((o) => o.v === v)?.l.replace(/^(Course|Class) · /, '') ?? 'Copy';

  const run = async () => {
    if (!source) return;
    setBusy(true); setFailed(null);
    const made: { id: string; label: string }[] = [];
    for (const v of picked) {
      const [scope, id] = v.split(':');
      const { data, error } = await supabase.rpc('duplicate_assessment', { p_assessment: source.id, p_course: scope === 'course' ? id : undefined, p_class: scope === 'class' ? id : undefined, p_title: name.trim() });
      if (error) { setFailed(`${label(v)}: ${errorMessage(error)}`); break; }
      made.push({ id: data as string, label: label(v) });
    }
    setBusy(false);
    void qc.invalidateQueries({ queryKey: ['teacher-assessments'] });
    if (made.length === 1 && made.length === picked.length) { toast.success('Copied — set the dates, then publish'); close(); nav(`/teach/assessments/${made[0].id}?tab=settings`); return; }
    if (made.length) setDone(made);
  };

  // The current class or course first: a resit or make-up quiz is the most common copy.
  const options = [...targets.options.filter((o) => o.v === here), ...targets.options.filter((o) => o.v !== here)];
  return (
    <Dialog open={Boolean(source)} onOpenChange={(o) => !o && close()} title="Duplicate assessment"
      description="The copy has the same questions and settings. It starts as a draft with no dates, so it can't open by mistake; attempts and results stay with the original."
      footer={done ? <Button onClick={close}>Done</Button> : <>
        <Button variant="outline" onClick={close}>Cancel</Button>
        <Button loading={busy} disabled={!picked.length || name.trim().length < 2} onClick={() => void run()} data-testid="duplicate-run">{picked.length > 1 ? `Make ${picked.length} copies` : 'Make a copy'}</Button>
      </>}>
      {done ? (
        <div className="space-y-3" data-testid="duplicate-done">
          <p className="flex items-center gap-2 font-semibold text-growth-700"><CheckCircle2 className="h-5 w-5" />Copied to {done.length} {done.length === 1 ? 'place' : 'places'}. Set the dates in each, then publish.</p>
          <ul className="space-y-1 text-sm">{done.map((d) => <li key={d.id}><Link to={`/teach/assessments/${d.id}?tab=settings`} className="font-semibold text-brand-700 hover:underline" onClick={close}>{d.label}</Link></li>)}</ul>
          {failed && <Alert tone="error" title="Not every copy was made">{failed}</Alert>}
        </div>
      ) : targets.loading ? <LoadingBlock rows={2} /> : (
        <div className="space-y-4">
          <Field label="Title of the copy"><Input value={name} maxLength={160} onChange={(e) => setTitle(e.target.value)} /></Field>
          <fieldset className="space-y-1">
            <legend className="mb-1 text-sm font-semibold text-ink-800">Copy to</legend>
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {options.map((o) => (
                <label key={o.v} className="flex cursor-pointer items-start gap-3 rounded-xl px-2 py-2 hover:bg-ink-50">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-brand-600)]" checked={picked.includes(o.v)} onChange={() => toggle(o.v)} />
                  <span className="text-sm">{o.l}{o.v === here && <span className="block text-xs text-ink-500">Same {o.v.startsWith('class') ? 'class' : 'course'} — for a resit or make-up</span>}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {failed && <Alert tone="error" title="Could not copy">{failed}</Alert>}
        </div>
      )}
    </Dialog>
  );
}
