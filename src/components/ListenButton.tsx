import { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, Square, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { cn } from '@/lib/utils';

/** Reads text aloud with the phone's own voice (free, no server). Shared by notes (1.2) and the study companion (3.2).
 *  Text is read in sentence-sized pieces: Chrome stops long utterances after ~15 s, and Android's pause() is unreliable,
 *  so Pause cancels after remembering the piece and Resume starts that piece again. */
export const RATES = [0.75, 1, 1.25] as const;
const RATE_KEY = 'pje:listen-rate';

export function speechSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';
}

function savedRate(): number {
  try { const r = Number(localStorage.getItem(RATE_KEY)); return (RATES as readonly number[]).includes(r) ? r : 1; } catch { return 1; }
}
function saveRate(r: number) { try { localStorage.setItem(RATE_KEY, String(r)); } catch { /* storage blocked */ } }

/** en-GB if the phone has one, otherwise any English voice, otherwise the default. */
export function pickVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const norm = (l: string) => l.replace('_', '-').toLowerCase();
  return voices.find((v) => norm(v.lang) === 'en-gb' && v.localService)
    ?? voices.find((v) => norm(v.lang) === 'en-gb')
    ?? voices.find((v) => norm(v.lang).startsWith('en') && v.localService)
    ?? voices.find((v) => norm(v.lang).startsWith('en'))
    ?? null;
}

/** Split into pieces of at most ~220 characters, at sentence ends where possible. */
export function chunkText(text: string, max = 220): string[] {
  const out: string[] = [];
  const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?;:\n]+[.!?;:]*\s*/g) ?? [];
  let cur = '';
  const push = (s: string) => { const t = s.trim(); if (t) out.push(t); };
  for (const s of sentences) {
    if ((cur + s).length <= max) { cur += s; continue; }
    push(cur);
    if (s.length <= max) { cur = s; continue; }
    // A very long sentence: break at spaces.
    let rest = s;
    while (rest.length > max) {
      const cut = rest.lastIndexOf(' ', max);
      const at = cut > max / 2 ? cut : max;
      push(rest.slice(0, at)); rest = rest.slice(at);
    }
    cur = rest;
  }
  push(cur);
  return out;
}

type State = 'idle' | 'playing' | 'paused';

export function ListenButton({ text, label = 'Listen', className }: { text: string; label?: string; className?: string }) {
  const [state, setState] = useState<State>('idle');
  const [rate, setRate] = useState(savedRate);
  const pieces = useRef<string[]>([]);
  const at = useRef(0);
  const run = useRef(0); // invalidates callbacks from cancelled utterances
  const voice = useRef<SpeechSynthesisVoice | null>(null);
  const supported = speechSupported();

  useEffect(() => {
    if (!supported) return;
    const load = () => { voice.current = pickVoice(window.speechSynthesis.getVoices()); };
    load();
    window.speechSynthesis.addEventListener?.('voiceschanged', load);
    return () => { window.speechSynthesis.removeEventListener?.('voiceschanged', load); };
  }, [supported]);

  const stopSpeech = useCallback(() => { run.current++; if (supported) window.speechSynthesis.cancel(); }, [supported]);
  // Stop when the text changes or the component goes away.
  useEffect(() => () => stopSpeech(), [stopSpeech]);
  useEffect(() => { stopSpeech(); setState('idle'); at.current = 0; }, [text, stopSpeech]);

  const speakFrom = useCallback((index: number, r: number) => {
    stopSpeech();
    const id = run.current;
    at.current = index;
    const next = (i: number) => {
      if (id !== run.current) return;
      if (i >= pieces.current.length) { setState('idle'); at.current = 0; return; }
      at.current = i;
      const u = new SpeechSynthesisUtterance(pieces.current[i]);
      if (voice.current) { u.voice = voice.current; u.lang = voice.current.lang; } else u.lang = 'en-GB';
      u.rate = r;
      u.onend = () => next(i + 1);
      u.onerror = (e) => { if (id === run.current && e.error !== 'interrupted' && e.error !== 'canceled') setState('idle'); };
      window.speechSynthesis.speak(u);
    };
    setState('playing');
    next(index);
  }, [stopSpeech]);

  if (!supported || !text.trim()) return null;

  const play = () => { pieces.current = chunkText(text); speakFrom(0, rate); };
  const pause = () => { stopSpeech(); setState('paused'); };
  const resume = () => speakFrom(at.current, rate);
  const stop = () => { stopSpeech(); at.current = 0; setState('idle'); };
  const changeRate = (r: number) => { setRate(r); saveRate(r); if (state === 'playing') speakFrom(at.current, r); };

  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)} data-testid="listen">
      {state === 'idle' && <Button size="sm" variant="outline" leftIcon={<Volume2 className="h-4 w-4" />} onClick={play}>{label}</Button>}
      {state === 'playing' && <Button size="sm" variant="outline" leftIcon={<Pause className="h-4 w-4" />} onClick={pause}>Pause</Button>}
      {state === 'paused' && <Button size="sm" variant="outline" leftIcon={<Play className="h-4 w-4" />} onClick={resume}>Resume</Button>}
      {state !== 'idle' && <Button size="sm" variant="ghost" leftIcon={<Square className="h-4 w-4" />} onClick={stop}>Stop</Button>}
      <div role="radiogroup" aria-label="Reading speed" className="inline-flex overflow-hidden rounded-lg border border-ink-200 text-xs font-semibold">
        {RATES.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={rate === r} onClick={() => changeRate(r)}
            className={cn('px-2.5 py-1.5', rate === r ? 'bg-brand-600 text-white' : 'text-ink-600 hover:bg-ink-50')}>{r}×</button>
        ))}
      </div>
    </div>
  );
}
