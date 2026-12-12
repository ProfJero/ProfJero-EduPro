import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Play, Zap } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, CardHeader, EmptyState, Field, Input, LoadingBlock, Select, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { errorMessage } from '@/lib/utils';
import { fmtDateTime } from '@/lib/dates';
import { call, KIND_LABEL, type Kind, type Recent } from './api';

type QType = 'choice' | 'true_false' | 'short';
type QuizQ = { id: string; type: string; prompt: string; in_use: boolean };

/** Class › Live activity tab (teacher): start a quick question, a live quiz or an exit ticket; past activities. */
export function TeacherLiveActivities({ classId }: { classId: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const [kind, setKind] = useState<Kind>('quick');
  const [busy, setBusy] = useState(false);
  const recent = useQuery({ queryKey: ['live-recent', classId], queryFn: () => call<Recent[]>('live_recent', { p_class: classId }) });
  const start = async (args: Record<string, unknown>) => {
    setBusy(true);
    try {
      const id = await call<string>('live_start', { p_class: classId, p_kind: kind, p_title: '', p_items: [], ...args });
      nav(`/teach/activity/${id}`);
    } catch (e) { toast.error('Could not start', errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <Card>
        <CardHeader title="Start a live activity" description="Students get a notification and a Join banner on the class page. Practice only: never in the gradebook. Ends by itself after 60 minutes." />
        <CardBody className="space-y-4">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Activity">
            {(['quick', 'quiz', 'exit'] as Kind[]).map((k) => (
              <Button key={k} variant={kind === k ? 'primary' : 'outline'} size="sm" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} data-testid={`kind-${k}`}>{KIND_LABEL[k]}</Button>
            ))}
          </div>
          {kind === 'quick' && <QuestionForm busy={busy} label="Start" onStart={(item) => void start({ p_items: [item] })} />}
          {kind === 'exit' && <ExitForm busy={busy} onStart={(item) => void start({ p_items: item ? [item] : [] })} />}
          {kind === 'quiz' && <QuizPicker classId={classId} busy={busy} onStart={(ids, title) => void start({ p_question_ids: ids, p_title: title })} />}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Recent activities" />
        <CardBody>
          {recent.isLoading ? <LoadingBlock rows={2} /> : recent.data?.length ? (
            <ul className="divide-y divide-ink-100">{recent.data.map((r) => (
              <li key={r.id}><button type="button" className="flex w-full items-center justify-between gap-2 py-2 text-left hover:text-brand-700" onClick={() => nav(`/teach/activity/${r.id}`)}>
                <span><span className="block font-semibold">{r.title}</span><span className="text-xs text-ink-500">{KIND_LABEL[r.kind]} · {fmtDateTime(r.started_at)} · {r.students} answered</span></span>
                {r.running ? <Badge tone="green">Running</Badge> : r.keep_results ? <Badge>Kept</Badge> : null}
              </button></li>
            ))}</ul>
          ) : <EmptyState icon={<Zap className="h-6 w-6" />} title="None yet" />}
        </CardBody>
      </Card>
    </div>
  );
}

function QuestionForm({ busy, label, onStart, optional = false }: { busy: boolean; label: string; optional?: boolean; onStart: (item: Record<string, unknown> | null) => void }) {
  const [type, setType] = useState<QType>('choice');
  const [prompt, setPrompt] = useState('');
  const [options, setOptions] = useState(['', '', '', '']);
  const [correct, setCorrect] = useState<number | null>(null);
  const filled = options.map((o) => o.trim()).filter(Boolean);
  const ready = optional ? !prompt.trim() || type !== 'choice' || filled.length >= 2 : prompt.trim() && (type !== 'choice' || filled.length >= 2);
  const submit = () => {
    if (!prompt.trim()) return onStart(null);
    const opts = type === 'choice' ? options.map((o) => o.trim()).filter(Boolean) : undefined;
    let c: number | null = correct;
    if (type === 'choice' && c != null) { const label = options[c]?.trim(); c = label ? opts!.indexOf(label) : null; }
    onStart({ type, prompt: prompt.trim(), options: opts, correct: type === 'short' ? null : c });
  };
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <Field label="Type"><Select value={type} onChange={(e) => { setType(e.target.value as QType); setCorrect(null); }} data-testid="q-type">
          <option value="choice">Multiple choice</option><option value="true_false">True / false</option><option value="short">Short answer</option>
        </Select></Field>
        <Field label={optional ? 'Your question (optional)' : 'Question'}><Input value={prompt} maxLength={500} onChange={(e) => setPrompt(e.target.value)} data-testid="q-prompt" /></Field>
      </div>
      {type === 'choice' && (
        <div className="grid gap-2 sm:grid-cols-2">{options.map((o, i) => (
          <div key={i} className="flex items-center gap-2">
            <input type="radio" name="live-correct" aria-label={`Choice ${i + 1} is right`} checked={correct === i} onChange={() => setCorrect(i)} />
            <Input value={o} maxLength={200} placeholder={`Choice ${i + 1}${i > 1 ? ' (optional)' : ''}`} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} data-testid={`q-opt-${i}`} />
          </div>
        ))}</div>
      )}
      {type === 'true_false' && (
        <div className="flex gap-4 text-sm">{['True', 'False'].map((t, i) => (
          <label key={t} className="flex items-center gap-1.5"><input type="radio" name="live-tf" checked={correct === i} onChange={() => setCorrect(i)} />{t} is right</label>
        ))}</div>
      )}
      {type !== 'short' && <p className="text-xs text-ink-500">Marking the right answer is optional. Students see it only when you tap Reveal.</p>}
      {type === 'short' && <p className="text-xs text-ink-500">Written answers never appear on the projector by themselves. You can show one at a time, without the name.</p>}
      <Button leftIcon={<Play className="h-4 w-4" />} onClick={submit} disabled={!ready} loading={busy} data-testid="live-start">{label}</Button>
    </div>
  );
}

function ExitForm({ busy, onStart }: { busy: boolean; onStart: (item: Record<string, unknown> | null) => void }) {
  return (
    <div className="space-y-3">
      <ul className="list-disc space-y-1 pl-5 text-sm text-ink-600">
        <li>How well did you understand today’s lesson? (1–4)</li>
        <li>Your own question, if you add one below</li>
        <li>What should we go over again? (written)</li>
      </ul>
      <QuestionForm busy={busy} label="Start exit ticket" optional onStart={onStart} />
    </div>
  );
}

function QuizPicker({ classId, busy, onStart }: { classId: string; busy: boolean; onStart: (ids: string[], title: string) => void }) {
  const [source, setSource] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState('Live quiz');
  const banks = useQuery({ queryKey: ['live-banks'], queryFn: async () => unwrap(await supabase.from('question_banks').select('id, title').order('title').limit(100)) });
  const closed = useQuery({
    queryKey: ['live-closed-quizzes', classId],
    queryFn: async () => unwrap(await supabase.from('assessments').select('id, title').eq('class_id', classId).lt('closes_at', new Date().toISOString()).neq('status', 'archived').order('closes_at', { ascending: false }).limit(30)),
  });
  const [kindOf, srcId] = source.split(':');
  const qs = useQuery({
    queryKey: ['live-quiz-questions', classId, source], enabled: Boolean(srcId),
    queryFn: () => call<QuizQ[]>('live_quiz_questions', { p_class: classId, p_bank: kindOf === 'b' ? srcId : null, p_assessment: kindOf === 'a' ? srcId : null }),
  });
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 30 ? p : [...p, id]));
  const usable = (qs.data ?? []).filter((q) => !q.in_use);
  return (
    <div className="space-y-3">
      <Field label="Questions from" hint="Choice and true/false questions with an answer. Questions in a quiz, test or exam that is still open (or not yet open) can’t be used, so live play never gives away answers.">
        <Select value={source} onChange={(e) => { setSource(e.target.value); setPicked([]); }} data-testid="quiz-source">
          <option value="">Choose a question bank or a closed quiz…</option>
          {(banks.data ?? []).length > 0 && <optgroup label="Question banks">{banks.data!.map((b) => <option key={b.id} value={`b:${b.id}`}>{b.title}</option>)}</optgroup>}
          {(closed.data ?? []).length > 0 && <optgroup label="Quizzes closed for everyone">{closed.data!.map((a) => <option key={a.id} value={`a:${a.id}`}>{a.title}</option>)}</optgroup>}
        </Select>
      </Field>
      {qs.isLoading && <LoadingBlock rows={2} />}
      {qs.error && <Alert tone="error">{errorMessage(qs.error)}</Alert>}
      {qs.data && (qs.data.length === 0 ? <p className="text-sm text-ink-500">No choice or true/false questions with an answer here.</p> : (
        <>
          <div className="flex items-center justify-between text-sm"><span>{picked.length} picked (up to 30)</span>
            <Button variant="ghost" size="sm" onClick={() => setPicked(usable.slice(0, 30).map((q) => q.id))}>Pick all usable</Button></div>
          <ul className="max-h-80 space-y-1 overflow-y-auto rounded-lg border border-ink-100 p-2">{qs.data.map((q) => (
            <li key={q.id}><label className={`flex items-start gap-2 rounded p-1.5 text-sm ${q.in_use ? 'text-ink-400' : 'hover:bg-ink-50'}`}>
              <input type="checkbox" disabled={q.in_use} checked={picked.includes(q.id)} onChange={() => toggle(q.id)} className="mt-0.5" data-testid="quiz-q" />
              <span>{q.prompt}{q.in_use && <span className="block text-xs">In a quiz still open for some students: available once it closes for everyone.</span>}</span>
            </label></li>
          ))}</ul>
        </>
      ))}
      <Field label="Title"><Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Button leftIcon={<Play className="h-4 w-4" />} disabled={picked.length === 0} loading={busy} onClick={() => onStart(picked, title)} data-testid="live-start">Start live quiz</Button>
    </div>
  );
}
