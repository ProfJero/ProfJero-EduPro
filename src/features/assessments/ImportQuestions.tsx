import { useRef, useState } from 'react';
import { CheckCircle2, Download, FileUp, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Dialog, useToast } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/utils';
import { usePublicSettings } from '@/features/administration/settings';
import { checkCurriculum, curriculumCodes, parseQuestionCsv, templateCsv, type ParsedFile } from './questionCsv';
import { useFeature } from '@/lib/features';
import { call } from '@/features/challenges/api';
import { DownloadCodes } from '@/features/readiness/CurriculumPicker';
import { qtypeLabel } from './QuestionBanks';

/** 1.6 · Import questions from a CSV file into a bank. The file is read here and never uploaded. */
export function ImportQuestionsDialog({ bankId, open, onClose, onImported }: { bankId: string; open: boolean; onClose: () => void; onImported: () => void }) {
  const toast = useToast();
  const settings = usePublicSettings();
  const tagsOn = useFeature('readiness').on;
  const lim = (settings.data?.['limits.question_import'] ?? {}) as { enabled?: boolean; max_rows?: number };
  const maxRows = Number(lim.max_rows ?? 200);
  const off = lim.enabled === false;
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; parsed: ParsedFile } | null>(null);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const reset = () => { setFile(null); setServerError(null); if (input.current) input.current.value = ''; };
  const close = () => { reset(); onClose(); };
  const pick = async (f: File | undefined) => {
    setServerError(null);
    if (!f) return;
    const parsed = parseQuestionCsv(await f.arrayBuffer(), maxRows);
    // 3.4: check every curriculum code in one request, so each row shows its own problem before importing.
    const codes = curriculumCodes(parsed.rows);
    if (codes.length) {
      let found: { code: string; matches: number }[] | null = null;
      if (tagsOn) {
        try { found = await call<{ code: string; matches: number }[]>('resolve_curriculum_codes', { p_codes: codes }); }
        catch (e) { parsed.fileProblems.push(`The curriculum codes could not be checked: ${errorMessage(e)}`); }
      }
      parsed.rows = checkCurriculum(parsed.rows, found, tagsOn);
    }
    setFile({ name: f.name, parsed });
  };
  const template = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([templateCsv()], { type: 'text/csv;charset=utf-8' }));
    a.download = 'questions-template.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const rows = file?.parsed.rows ?? [];
  const bad = rows.filter((r) => r.problems.length);
  const ready = Boolean(file) && !file!.parsed.fileProblems.length && rows.length > 0 && !bad.length;
  const run = async () => {
    setBusy(true); setServerError(null);
    const { data, error } = await supabase.rpc('import_questions', { p_bank: bankId, p_rows: rows.map((r) => r.payload!) as never });
    setBusy(false);
    if (error) { setServerError(errorMessage(error)); return; }
    toast.success(`${data} question${data === 1 ? '' : 's'} added`);
    onImported(); close();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()} title="Import questions from a CSV file" size="xl"
      description="Fill in the template in Excel or Google Sheets, save it as CSV, then choose it here. The file stays on your device."
      footer={<>
        <Button variant="outline" onClick={close}>Cancel</Button>
        <Button loading={busy} disabled={!ready || off} onClick={() => void run()} data-testid="import-run">{ready ? `Import ${rows.length} question${rows.length === 1 ? '' : 's'}` : 'Import'}</Button>
      </>}>
      <div className="space-y-4">
        {off && <Alert tone="warning" title="Question import is switched off for now">Adding questions one by one still works.</Alert>}
        <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-700">
          <li>Download the template: it has one example of every question type.</li>
          <li>Replace the examples with your questions. For choices, put the letter in <b>correct</b> (<code>B</code>, or <code>A;C</code> for several). For fill in the blank, separate accepted answers with <code>|</code>. For matching, write <code>left = right</code> in the option columns; for ordering, list the items in the right order.</li>
          {tagsOn && <li>Optional: put sub-strand codes in <b>curriculum</b> (up to 3, separated by <code>|</code>) so the questions arrive tagged for Readiness. Download the codes for your subject below.</li>}
          <li>Save as CSV (comma or semicolon, any Excel CSV type) and choose the file. Up to {maxRows} questions at a time.</li>
        </ol>
        {tagsOn && <DownloadCodes />}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" leftIcon={<Download className="h-4 w-4" />} onClick={template}>Download template</Button>
          <Button variant="outline" leftIcon={<FileUp className="h-4 w-4" />} onClick={() => input.current?.click()}>{file ? 'Choose another file' : 'Choose CSV file'}</Button>
          <input ref={input} type="file" accept=".csv,text/csv,text/plain" className="sr-only" aria-label="CSV file" data-testid="csv-input" onChange={(e) => void pick(e.target.files?.[0])} />
        </div>

        {file && (
          <div className="space-y-3" data-testid="import-preview">
            <p className="text-sm text-ink-600"><b>{file.name}</b> · {rows.length} question{rows.length === 1 ? '' : 's'} · {file.parsed.delimiter === ';' ? 'semicolon' : file.parsed.delimiter === '\t' ? 'tab' : 'comma'} separated{file.parsed.encoding ? ` · ${file.parsed.encoding}` : ''}</p>
            {file.parsed.fileProblems.map((p) => <Alert key={p} tone="error">{p}</Alert>)}
            {bad.length > 0 && <Alert tone="error" title={`${bad.length} row${bad.length === 1 ? ' needs' : 's need'} fixing — nothing has been added`}>Fix {bad.length === 1 ? 'it' : 'them'} in your spreadsheet, save, and choose the file again.</Alert>}
            {ready && <Alert tone="success" title="Every row is ready">Check the list, then press Import. Either all of them are added or none.</Alert>}
            {serverError && <Alert tone="error" title="Nothing was added">{serverError}</Alert>}
            {rows.length > 0 && (
              <div className="max-h-[45vh] overflow-y-auto rounded-xl border border-ink-200">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-ink-50 text-xs uppercase tracking-wider text-ink-500"><tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Question</th><th className="px-3 py-2">Check</th></tr></thead>
                  <tbody className="divide-y divide-ink-100">
                    {[...bad, ...rows.filter((r) => !r.problems.length)].map((r) => (
                      <tr key={r.row} data-testid={r.problems.length ? 'row-bad' : 'row-ok'}>
                        <td className="px-3 py-2 align-top tabular-nums text-ink-500">{r.row}</td>
                        <td className="px-3 py-2 align-top"><Badge className="mb-1">{qtypeLabel(r.type) || '—'}</Badge><p className="line-clamp-2 break-words">{r.prompt || <span className="text-ink-400">(empty)</span>}</p></td>
                        <td className="px-3 py-2 align-top">{r.problems.length
                          ? <ul className="space-y-0.5 text-red-700">{r.problems.map((p) => <li key={p} className="flex gap-1"><XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{p}</li>)}</ul>
                          : <span className="inline-flex items-center gap-1 text-growth-700"><CheckCircle2 className="h-3.5 w-3.5" />OK</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
