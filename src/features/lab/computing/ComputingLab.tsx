import { useEffect, useMemo, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Cpu, Eye, Pause, Play, RotateCcw } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, CardHeader, EmptyState, Input, LoadingBlock } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useFeature } from '@/lib/features';
import { LabToolShell, Slider } from '../LabToolShell';
import { GATES, evaluate, inputsFor, truthTable, type Gate } from './logic';
import { lessonProgram, showCell, START, trace, type Memory, type Part, type Stage } from './machine';
import { BASE_NAME, MAX, divisionSteps, format, nibbleGroups, nibbles, parse, placeValues, type Base } from './numbers';

const TOOLS = ['logic-gates', 'machine-cycle', 'number-converter'] as const;

/** Computing Lab (Phase 1.5): pure front-end simulators — nothing is stored or sent. */
export function ComputingLab() {
  const { tool = 'logic-gates' } = useParams();
  const flag = useFeature('computing_sims');
  if (flag.loading) return <LoadingBlock />;
  if (!flag.visible) return <EmptyState icon={<Cpu className="h-7 w-7" />} title="Computing Lab — coming soon" description="Logic gates, the Fetch–Decode–Execute–Store cycle and a number converter are on the way." />;
  if (!TOOLS.includes(tool as (typeof TOOLS)[number])) return <Navigate to="/lab/computing/logic-gates" replace />;
  return (
    <LabToolShell lab="computing" tool={tool} toolHeading title="Computing Lab" description="Explore how computers work: gates, the processor cycle and number systems. Works offline after the first visit.">
      {flag.preview && <Alert tone="warning" title="Preview — hidden from learners"><span className="inline-flex items-center gap-1.5"><Eye className="h-4 w-4" />Only platform admins can see this until “Computing Lab” is switched on in Usage limits & switches → New features.</span></Alert>}
      {tool === 'logic-gates' && <LogicGates />}
      {tool === 'machine-cycle' && <MachineCycle />}
      {tool === 'number-converter' && <NumberConverter />}
    </LabToolShell>
  );
}

/* ----------------------------------------------------------------- Logic gates */

function GateSymbol({ g, a, b, q }: { g: Gate; a: 0 | 1; b: 0 | 1; q: 0 | 1 }) {
  const on = 'var(--color-growth-500)', off = 'var(--color-ink-300)';
  const one = inputsFor(g) === 1;
  const bubble = g === 'NOT' || g === 'NAND' || g === 'NOR';
  const body = g === 'AND' || g === 'NAND' ? 'M60 20 H95 A40 40 0 0 1 95 100 H60 Z'
    : g === 'NOT' ? 'M60 20 L130 60 L60 100 Z'
    : 'M55 20 Q90 20 135 60 Q90 100 55 100 Q75 60 55 20 Z';
  const outX = bubble ? 146 : 135;
  return (
    <svg viewBox="0 0 220 120" className="h-auto w-full max-w-sm" role="img" aria-label={`${g} gate: inputs ${one ? a : `${a} and ${b}`}, output ${q}`}>
      {one ? <line x1="0" y1="60" x2="62" y2="60" stroke={a ? on : off} strokeWidth="6" /> : <>
        <line x1="0" y1="40" x2="66" y2="40" stroke={a ? on : off} strokeWidth="6" />
        <line x1="0" y1="80" x2="66" y2="80" stroke={b ? on : off} strokeWidth="6" />
      </>}
      {g === 'XOR' && <path d="M45 20 Q65 60 45 100" fill="none" stroke="currentColor" strokeWidth="4" />}
      <path d={body} fill="var(--color-surface)" stroke="currentColor" strokeWidth="4" />
      {bubble && <circle cx={g === 'NOT' ? 138 : 143} cy="60" r="7" fill="var(--color-surface)" stroke="currentColor" strokeWidth="4" />}
      <line x1={outX} y1="60" x2="190" y2="60" stroke={q ? on : off} strokeWidth="6" />
      <circle cx="202" cy="60" r="14" fill={q ? 'var(--color-sun-400)' : 'var(--color-ink-200)'} stroke="currentColor" strokeWidth="3" style={q ? { filter: 'drop-shadow(0 0 8px var(--color-sun-400))' } : undefined} />
      <text x="92" y="66" textAnchor="middle" fontSize="15" fontWeight="800" fill="currentColor">{g}</text>
    </svg>
  );
}

function LogicGates() {
  const [g, setG] = useState<Gate>('AND');
  const [a, setA] = useState<0 | 1>(0);
  const [b, setB] = useState<0 | 1>(0);
  const one = inputsFor(g) === 1;
  const q = evaluate(g, a, b);
  const info = GATES.find((x) => x.id === g)!;
  const rows = truthTable(g);
  const Toggle = ({ label, v, set }: { label: string; v: 0 | 1; set: (x: 0 | 1) => void }) => (
    <button type="button" onClick={() => set(v ? 0 : 1)} aria-pressed={v === 1} aria-label={`Input ${label} is ${v}. Tap to change.`}
      className={cn('flex h-16 w-24 flex-col items-center justify-center rounded-2xl border-2 text-sm font-bold transition', v ? 'border-growth-600 bg-growth-600 text-white' : 'border-ink-300 bg-surface text-ink-700')}>
      <span>Input {label}</span><span className="text-2xl tabular-nums leading-none">{v}</span>
    </button>
  );
  return (
    <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr]">
      <Card><CardBody className="space-y-5">
        <div className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-500">SHS 1 textbook</p>
          <div className="flex flex-wrap gap-2">{GATES.filter((x) => x.core).map((x) => <GateButton key={x.id} id={x.id} active={g === x.id} onClick={() => setG(x.id)} />)}</div>
          <p className="pt-1 text-xs font-bold uppercase tracking-wide text-ink-500">Extension</p>
          <div className="flex flex-wrap gap-2">{GATES.filter((x) => !x.core).map((x) => <GateButton key={x.id} id={x.id} active={g === x.id} onClick={() => setG(x.id)} extension />)}</div>
        </div>
        <div className="flex flex-col items-center gap-4 sm:flex-row" data-no-contrast>
          <div className="flex gap-3 sm:flex-col"><Toggle label="A" v={a} set={setA} />{!one && <Toggle label="B" v={b} set={setB} />}</div>
          <div className="w-full text-ink-900"><GateSymbol g={g} a={a} b={b} q={q} /></div>
          <div className="text-center"><p className="text-xs font-bold uppercase text-ink-500">Output Q</p><p className={cn('text-4xl font-extrabold tabular-nums', q ? 'text-growth-700' : 'text-ink-400')} data-testid="gate-output">{q}</p></div>
        </div>
        <p className="rounded-xl bg-ink-50 p-3 text-sm text-ink-700"><b>{g}{!info.core && ' (extension)'}:</b> {info.rule} <span className="font-mono">{info.boolean}</span></p>
      </CardBody></Card>
      <Card>
        <CardHeader title={`${g} truth table`} description="The highlighted row matches your inputs." />
        <CardBody>
          <table className="w-full text-center text-lg tabular-nums" data-testid="truth-table">
            <thead className="text-sm text-ink-500"><tr><th className="py-1">A</th>{!one && <th>B</th>}<th>Q</th></tr></thead>
            <tbody>{rows.map((r, i) => {
              const cur = r.a === a && (one || r.b === b);
              return <tr key={i} aria-current={cur ? 'true' : undefined} className={cn('border-t border-ink-100', cur && 'bg-sun-100 font-extrabold')}><td className="py-1.5">{r.a}</td>{!one && <td>{r.b}</td>}<td className={r.q ? 'text-growth-700' : ''}>{r.q}</td></tr>;
            })}</tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  );
}
function GateButton({ id, active, onClick, extension }: { id: Gate; active: boolean; onClick: () => void; extension?: boolean }) {
  return <button type="button" onClick={onClick} aria-pressed={active}
    className={cn('rounded-xl border px-4 py-2 text-sm font-bold', active ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-200 bg-surface text-ink-700 hover:border-brand-300')}>
    {id}{extension && <span className={cn('ml-1.5 text-[0.65rem] font-semibold uppercase', active ? 'text-white/80' : 'text-ink-400')}>Ext.</span>}
  </button>;
}

/* -------------------------------------------------------- Machine (FDES) cycle */

const STAGES: Stage[] = ['Fetch', 'Decode', 'Execute', 'Store'];

function MachineCycle() {
  const [load, setLoad] = useState(45);
  const [add, setAdd] = useState(35);
  const program = useMemo<Memory>(() => ({ ...lessonProgram(), 100: { op: 'LOAD', operand: load }, 101: { op: 'ADD', operand: add } }), [load, add]);
  const steps = useMemo(() => trace(program, START), [program]);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  useEffect(() => { setI(0); setPlaying(false); }, [steps]);
  useEffect(() => {
    if (!playing) return;
    if (i >= steps.length - 1) { setPlaying(false); return; }
    const t = setTimeout(() => setI((x) => Math.min(x + 1, steps.length - 1)), 2400 / speed);
    return () => clearTimeout(t);
  }, [playing, i, steps.length, speed]);
  const s = steps[i];
  const on = (p: Part) => s.active.includes(p);
  const Reg = ({ id, label, value }: { id: Part; label: string; value: string | number | null }) => (
    <div className={cn('rounded-xl border-2 p-2 text-center transition', on(id) ? 'border-brand-500 bg-brand-50 shadow' : 'border-ink-200 bg-surface')} data-active={on(id) || undefined}>
      <p className="text-[0.65rem] font-bold uppercase tracking-wide text-ink-500">{label}</p><p className="font-mono text-base font-extrabold tabular-nums">{value ?? '—'}</p>
    </div>
  );
  const Bus = ({ id, label, color }: { id: Part; label: string; color: string }) => (
    <div className="flex items-center gap-2 text-xs font-semibold text-ink-600">
      <span className={cn('h-2 flex-1 rounded-full transition', on(id) ? `${color} animate-pulse` : 'bg-ink-200')} /><span className={cn('w-24 shrink-0', on(id) && 'font-extrabold text-ink-900')}>{label}</span>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" aria-label="Stages">{STAGES.map((st) => <span key={st} className={cn('rounded-full px-3.5 py-1.5 text-sm font-bold', s.stage === st ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-500')}>{st}</span>)}
        {s.stage === 'Done' && <span className="rounded-full bg-growth-600 px-3.5 py-1.5 text-sm font-bold text-white">Done</span>}</div>
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]" data-no-contrast>
        <Card><CardBody className="space-y-4">
          <p className="flex items-center gap-2 font-bold"><Cpu className="h-5 w-5 text-brand-600" />Processor (CPU)</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Reg id="PC" label="Program counter (PC)" value={s.cpu.pc} />
            <Reg id="MAR" label="Memory address reg. (MAR)" value={s.cpu.mar} />
            <Reg id="MDR" label="Memory data reg. (MDR)" value={s.cpu.mdr} />
            <Reg id="CIR" label="Instruction reg. (CIR)" value={s.cpu.cir} />
            <Reg id="ACC" label="Accumulator (ACC)" value={s.cpu.acc} />
            <div className="grid grid-cols-2 gap-2"><Reg id="ALU" label="ALU" value={on('ALU') ? '+' : ''} /><Reg id="CU" label="Control unit" value={on('CU') ? '●' : ''} /></div>
          </div>
          <div className="space-y-2 rounded-xl bg-ink-50 p-3">
            <Bus id="address-bus" label="Address bus" color="bg-brand-500" />
            <Bus id="data-bus" label="Data bus" color="bg-growth-500" />
            <Bus id="control-bus" label="Control bus" color="bg-sun-500" />
          </div>
        </CardBody></Card>
        <Card className={cn(on('memory') && 'ring-2 ring-brand-400')}><CardBody>
          <p className="mb-2 font-bold">Main memory</p>
          <table className="w-full font-mono text-sm" data-testid="memory">
            <thead className="text-left text-xs text-ink-500"><tr><th className="py-1">Address</th><th>Contents</th></tr></thead>
            <tbody>{[100, 101, 102, 103].map((addr) => (
              <tr key={addr} className={cn('border-t border-ink-100', s.highlight === addr && 'bg-sun-100 font-extrabold', s.cpu.pc === addr && 'outline outline-2 -outline-offset-2 outline-brand-300')}>
                <td className="py-1.5">{addr}</td><td data-testid={`mem-${addr}`}>{showCell(s.memory[addr])}</td>
              </tr>
            ))}</tbody>
          </table>
          <p className="mt-2 text-xs text-ink-500">LOAD and ADD use the number itself; STORE writes the accumulator to the address given.</p>
        </CardBody></Card>
      </div>
      <div className="card p-4" aria-live="polite"><p className="text-xs font-bold uppercase text-brand-700">Step {i + 1} of {steps.length} · {s.stage}</p><p className="mt-1 text-ink-800" data-testid="cycle-text">{s.text}</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" leftIcon={<ChevronLeft className="h-4 w-4" />} disabled={i === 0} onClick={() => { setPlaying(false); setI(i - 1); }}>Back</Button>
        <Button leftIcon={<ChevronRight className="h-4 w-4" />} disabled={i >= steps.length - 1} onClick={() => { setPlaying(false); setI(i + 1); }}>Step</Button>
        <Button variant="secondary" leftIcon={playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />} disabled={i >= steps.length - 1 && !playing} onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Run'}</Button>
        <Button variant="ghost" leftIcon={<RotateCcw className="h-4 w-4" />} onClick={() => { setPlaying(false); setI(0); }}>Reset</Button>
        <div className="w-44"><Slider label="Speed" value={speed} min={1} max={5} onChange={setSpeed} unit="×" /></div>
      </div>
      <details className="card p-4 text-sm">
        <summary className="cursor-pointer font-semibold">Change the numbers in the program</summary>
        <div className="mt-3 flex flex-wrap gap-3">
          <label className="flex items-center gap-2">100: LOAD <Input type="number" min={0} max={999} value={load} onChange={(e) => setLoad(Math.max(0, Math.min(999, Number(e.target.value) || 0)))} className="h-9 w-20" aria-label="Number to load" /></label>
          <label className="flex items-center gap-2">101: ADD <Input type="number" min={0} max={999} value={add} onChange={(e) => setAdd(Math.max(0, Math.min(999, Number(e.target.value) || 0)))} className="h-9 w-20" aria-label="Number to add" /></label>
          <span className="flex items-center text-ink-600">102: STORE 103</span>
          {(load !== 45 || add !== 35) && <Button size="sm" variant="ghost" onClick={() => { setLoad(45); setAdd(35); }}>Back to the lesson program</Button>}
        </div>
      </details>
    </div>
  );
}

/* ------------------------------------------------------------ Number converter */

function NumberConverter() {
  const [base, setBase] = useState<Base>(10);
  const [text, setText] = useState('80');
  const r = parse(text, base);
  const n = 'value' in r ? r.value : null;
  const examples: [string, Base][] = [['80', 10], ['255', 10], ['1010', 2], ['2F', 16]];
  return (
    <div className="space-y-4">
      <Card><CardBody className="space-y-3">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Number base">{([2, 10, 16] as Base[]).map((b) => (
          <button key={b} type="button" role="radio" aria-checked={base === b} onClick={() => { if (n != null) setText(format(n, b)); setBase(b); }}
            className={cn('rounded-xl border px-4 py-2 text-sm font-bold', base === b ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-200 bg-surface text-ink-700')}>{BASE_NAME[b]} <span className="opacity-70">(base {b})</span></button>
        ))}</div>
        <Input value={text} onChange={(e) => setText(e.target.value)} inputMode={base === 16 ? 'text' : 'numeric'} aria-label={`${BASE_NAME[base]} number`} className="h-14 font-mono text-2xl" autoCapitalize="characters" />
        {'error' in r && <p className="text-sm font-semibold text-red-600" role="alert">{r.error}</p>}
        <div className="flex flex-wrap gap-1.5 text-sm">Try: {examples.map(([t, b]) => <button key={t + b} type="button" className="rounded-full border border-ink-200 px-2.5 py-0.5 font-mono hover:border-brand-300" onClick={() => { setBase(b); setText(t); }}>{t}<sub>{b}</sub></button>)}</div>
      </CardBody></Card>
      {n != null && <>
        <div className="grid gap-3 sm:grid-cols-3" data-testid="conversions">
          <Result label="Binary (base 2)" value={nibbles(n)} />
          <Result label="Denary (base 10)" value={String(n)} />
          <Result label="Hexadecimal (base 16)" value={format(n, 16)} />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          {base !== 2 && <Working title={`Denary ${n} → binary: keep dividing by 2`} rows={divisionSteps(n, 2)} base={2} />}
          {base === 2 && <PlaceTable s={format(n, 2)} base={2} total={n} />}
          {base !== 16 && <Working title={`Denary ${n} → hexadecimal: keep dividing by 16`} rows={divisionSteps(n, 16)} base={16} />}
          {base === 16 && <PlaceTable s={format(n, 16)} base={16} total={n} />}
          <Card><CardHeader title="Binary ↔ hexadecimal: groups of 4 bits" /><CardBody>
            <div className="flex flex-wrap gap-2">{nibbleGroups(n).map((g, k) => <div key={k} className="rounded-xl border border-ink-200 px-3 py-2 text-center font-mono"><p className="text-base">{g.bits}</p><p className="text-xl font-extrabold text-brand-700">{g.hex}</p></div>)}</div>
            <p className="mt-2 text-sm text-ink-600">Each group of 4 bits is one hex digit (0000 = 0 … 1111 = F).</p>
          </CardBody></Card>
        </div>
      </>}
      <p className="text-xs text-ink-500">Whole numbers from 0 to {MAX.toLocaleString()} (16 bits).</p>
    </div>
  );
}
function Result({ label, value }: { label: string; value: string }) {
  return <div className="card p-4"><p className="text-xs font-bold uppercase tracking-wide text-ink-500">{label}</p><p className="mt-1 break-all font-mono text-2xl font-extrabold">{value}</p></div>;
}
function Working({ title, rows, base }: { title: string; rows: ReturnType<typeof divisionSteps>; base: 2 | 16 }) {
  return (
    <Card><CardHeader title={title} description="Read the remainders from the bottom up." /><CardBody>
      <table className="w-full font-mono text-sm tabular-nums">
        <thead className="text-left text-xs text-ink-500"><tr><th className="py-1">Divide</th><th>Quotient</th><th>Remainder</th></tr></thead>
        <tbody>{rows.map((r, k) => <tr key={k} className="border-t border-ink-100"><td className="py-1">{r.dividend} ÷ {base}</td><td>{r.quotient}</td><td className="font-extrabold text-brand-700">{r.remainder}{base === 16 && r.remainder > 9 ? ` (${r.digit})` : ''}</td></tr>)}</tbody>
      </table>
      <p className="mt-2 text-sm">Answer: <b className="font-mono">{rows.map((r) => r.digit).reverse().join('')}</b><sub>{base}</sub></p>
    </CardBody></Card>
  );
}
function PlaceTable({ s, base, total }: { s: string; base: 2 | 16; total: number }) {
  const rows = placeValues(s, base);
  return (
    <Card><CardHeader title={`${base === 2 ? 'Binary' : 'Hexadecimal'} → denary: place values`} /><CardBody>
      <div className="flex flex-wrap gap-1.5">{rows.map((r, k) => <div key={k} className="min-w-12 rounded-xl border border-ink-200 px-2 py-1.5 text-center font-mono"><p className="text-[0.65rem] text-ink-500">{r.place}</p><p className="text-lg font-extrabold">{r.digit}</p></div>)}</div>
      <p className="mt-3 break-words font-mono text-sm">{rows.filter((r) => r.value).map((r) => r.value).join(' + ') || '0'} = <b>{total}</b></p>
      <Badge className="mt-2">Add the place values where the digit is not 0</Badge>
    </CardBody></Card>
  );
}
