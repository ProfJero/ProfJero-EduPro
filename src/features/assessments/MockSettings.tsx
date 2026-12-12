import { Plus, Trash2 } from 'lucide-react';
import { Button, Checkbox, Field, Input, Textarea } from '@/components/ui';
import { isoToLocalInput, localInputToIso } from '@/lib/dates';
import { sectionLetter, type Section, autoInstructions } from './mock';

type Value = { mock: boolean; sections: Section[]; results_release_at: string | null };

/** 2.6 Settings › Mock exam & sections. Saved with the other settings. */
export function MockSettings({ value, onChange, preview, counts }: {
  value: Value; onChange: (v: Partial<Value>) => void; preview: boolean; counts: number[];
}) {
  const sections = value.sections;
  const setSection = (i: number, patch: Partial<Section>) => onChange({ sections: sections.map((s, k) => (k === i ? { ...s, ...patch } : s)) });
  const num = (v: string) => (v.trim() === '' ? null : Math.max(1, Math.round(Number(v))));
  return (
    <section className="space-y-4 border-t border-ink-100 pt-5" data-testid="mock-settings">
      <h2 className="text-lg font-extrabold">Mock exam & sections{preview ? ' (preview)' : ''}</h2>
      <Checkbox label="This is a mock exam" data-testid="mock-toggle" checked={value.mock} onChange={(e) => onChange({ mock: e.target.checked })}
        description="Always an exam with one attempt. Needs a time limit; the paper is handed in automatically when time runs out (time lost waiting for the network is given back, up to 10 minutes). Results show a Mock grade (A1–F9)." />
      <Field label="Release results on" hint="Results open by themselves at this time and students are told (within the hour). Leave empty to release them yourself.">
        <Input type="datetime-local" value={isoToLocalInput(value.results_release_at)} onChange={(e) => onChange({ results_release_at: localInputToIso(e.target.value) })} data-testid="release-at" />
      </Field>
      <div className="space-y-3">
        <p className="text-sm font-semibold">Sections</p>
        {sections.length === 0 && <p className="text-sm text-ink-500">No sections: all questions form one paper.</p>}
        {sections.map((s, i) => (
          <div key={i} className="space-y-3 rounded-xl border border-ink-200 p-3" data-testid="section-row">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-brand-50 text-sm font-bold text-brand-700">{sectionLetter(i + 1)}</span>
              <Input aria-label={`Section ${sectionLetter(i + 1)} title`} value={s.title} maxLength={80} onChange={(e) => setSection(i, { title: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label={`Remove section ${sectionLetter(i + 1)}`} onClick={() => onChange({ sections: sections.filter((_, k) => k !== i) })}><Trash2 className="h-4 w-4" /></Button>
            </div>
            <Textarea aria-label={`Section ${sectionLetter(i + 1)} instructions`} rows={2} maxLength={1500} placeholder={autoInstructions(s.pool_size ? Math.min(s.pool_size, counts[i] ?? 0) : counts[i] ?? 0, s.best)} value={s.instructions} onChange={(e) => setSection(i, { instructions: e.target.value })} />
            {!(s.instructions ?? "").trim() && <p className="-mt-1 text-xs text-ink-500" data-testid="section-auto">Students see: “{autoInstructions(s.pool_size ? Math.min(s.pool_size, counts[i] ?? 0) : counts[i] ?? 0, s.best)}” — written from the numbers below. Type your own to replace it.</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Questions each student gets" hint={`${counts[i] ?? 0} in this section. Empty = all of them; fewer = a random set per student.`}>
                <Input type="number" min={1} max={500} value={s.pool_size ?? ''} onChange={(e) => setSection(i, { pool_size: num(e.target.value) })} data-testid="section-pool" />
              </Field>
              <Field label="Answer any" hint="Empty = answer all. A number = only each student’s best answers count, and the section is out of that many questions.">
                <Input type="number" min={1} max={50} value={s.best ?? ''} onChange={(e) => setSection(i, { best: num(e.target.value) })} data-testid="section-best" />
              </Field>
            </div>
          </div>
        ))}
        {sections.length < 6 && (
          <Button variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />} data-testid="section-add"
            onClick={() => onChange({ sections: [...sections, { title: `Section ${sectionLetter(sections.length + 1)}`, instructions: '', pool_size: null, best: null }] })}>Add a section</Button>
        )}
        {sections.length > 0 && <p className="text-xs text-ink-500">Put each question in a section on the Questions tab. With sections, the integrity question pool is not used: set a pool per section instead.</p>}
      </div>
    </section>
  );
}
