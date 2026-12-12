import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { Button, Field, Select, useToast } from '@/components/ui';
import { errorMessage } from '@/lib/utils';
import { downloadCodes, tagLabel, useCurriculumCodes, useSubjects, type Tag } from './curriculum';

/** Subject → strand → sub-strand, each sub-strand shown with its code. Calls onPick with the chosen sub-strand. */
export function CurriculumPicker({ onPick, value, compact = false }: { onPick: (t: Tag | null) => void; value?: string | null; compact?: boolean }) {
  const subjects = useSubjects();
  const [subject, setSubject] = useState('');
  const [strand, setStrand] = useState('');
  const codes = useCurriculumCodes(subject || null);
  const strands = useMemo(() => {
    const m = new Map<string, { id: string; code: string | null; title: string }>();
    for (const r of codes.data ?? []) if (!m.has(r.strand_id)) m.set(r.strand_id, { id: r.strand_id, code: r.strand_code, title: r.strand });
    return [...m.values()];
  }, [codes.data]);
  const subs = (codes.data ?? []).filter((r) => r.strand_id === strand);
  const frameworks = useMemo(() => [...new Set((subjects.data ?? []).map((s) => s.framework))], [subjects.data]);
  const grid = compact ? 'grid gap-2 sm:grid-cols-3' : 'grid gap-3 sm:grid-cols-3';
  return (
    <div className={grid} data-testid="curriculum-picker">
      <Field label="Subject">
        <Select value={subject} onChange={(e) => { setSubject(e.target.value); setStrand(''); onPick(null); }} data-testid="pick-subject">
          <option value="">Choose a subject…</option>
          {frameworks.map((f) => (
            <optgroup key={f} label={f}>
              {(subjects.data ?? []).filter((s) => s.framework === f).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </optgroup>
          ))}
        </Select>
      </Field>
      <Field label="Strand">
        <Select value={strand} disabled={!subject || codes.isLoading} onChange={(e) => { setStrand(e.target.value); onPick(null); }} data-testid="pick-strand">
          <option value="">{codes.isLoading ? 'Loading…' : 'Choose a strand…'}</option>
          {strands.map((s) => <option key={s.id} value={s.id}>{tagLabel(s)}</option>)}
        </Select>
      </Field>
      <Field label="Sub-strand">
        <Select value={value ?? ''} disabled={!strand} data-testid="pick-sub-strand"
          onChange={(e) => { const r = subs.find((x) => x.sub_strand_id === e.target.value); onPick(r ? { id: r.sub_strand_id, code: r.sub_strand_code, title: r.sub_strand } : null); }}>
          <option value="">Choose a sub-strand…</option>
          {subs.map((r) => <option key={r.sub_strand_id} value={r.sub_strand_id}>{tagLabel({ code: r.sub_strand_code, title: r.sub_strand })}</option>)}
        </Select>
      </Field>
    </div>
  );
}

/** "Download curriculum codes": pick a subject, get a CSV of its strand and sub-strand codes. */
export function DownloadCodes() {
  const toast = useToast();
  const subjects = useSubjects();
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    const s = subjects.data?.find((x) => x.id === subject);
    if (!s) return;
    setBusy(true);
    try { const n = await downloadCodes(s); toast.success('Codes downloaded', `${n} sub-strands in ${s.title}`); }
    catch (e) { toast.error('Could not download', errorMessage(e)); } finally { setBusy(false); }
  };
  const frameworks = [...new Set((subjects.data ?? []).map((s) => s.framework))];
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="download-codes">
      <Field label="Download curriculum codes" className="min-w-[14rem] flex-1">
        <Select value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="codes-subject">
          <option value="">Choose a subject…</option>
          {frameworks.map((f) => (
            <optgroup key={f} label={f}>
              {(subjects.data ?? []).filter((s) => s.framework === f).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </optgroup>
          ))}
        </Select>
      </Field>
      <Button variant="secondary" leftIcon={<Download className="h-4 w-4" />} disabled={!subject} loading={busy} onClick={() => void go()} data-testid="codes-download">Download CSV</Button>
    </div>
  );
}
