import { useState } from 'react';
import { CheckCircle2, FileVideo, Info } from 'lucide-react';
import { Field, Input, Textarea } from '@/components/ui';
import { HELP_DRIVE, HELP_YOUTUBE, formatTime, parseTime, parseVideoLink, videoOf, youtubeThumb, type VideoContent } from '@/lib/videoLinks';

type C = Record<string, unknown>;

function linkFor(c: VideoContent): string {
  if (c.source === 'youtube' && c.id) return `https://youtu.be/${c.id}`;
  if (c.source === 'drive' && c.id) return `https://drive.google.com/file/d/${c.id}/view`;
  return c.url ?? '';
}

/**
 * Phase 1.3 (features.video_lessons on): a video comes only from a link. We keep just the ID
 * (YouTube or Google Drive) or the Vimeo URL. Videos uploaded before 1.3 keep playing.
 */
export function VideoEditor({ c, onChange }: { c: C; onChange: (c: C) => void }) {
  const vc = c as VideoContent;
  const current = videoOf(vc);
  const [link, setLink] = useState(() => (current?.source === 'file' ? '' : linkFor(vc)));
  const [error, setError] = useState<string | null>(null);
  const [startText, setStartText] = useState(vc.start ? formatTime(vc.start) : '');
  const [endText, setEndText] = useState(vc.end ? formatTime(vc.end) : '');
  const [timeError, setTimeError] = useState<string | null>(null);
  const keep = { caption: vc.caption, transcript: vc.transcript };

  const applyLink = (raw: string) => {
    setLink(raw);
    if (!raw.trim()) {
      setError(null);
      if (current?.source !== 'file') onChange({ ...keep, url: '' });
      return;
    }
    const r = parseVideoLink(raw);
    if (!r.ok) { setError(r.error); return; }
    setError(null);
    const v = r.video;
    if (v.source === 'youtube') {
      const start = v.start ?? parseTime(startText) ?? undefined;
      if (v.start) setStartText(formatTime(v.start));
      const end = parseTime(endText) ?? undefined;
      onChange({ ...keep, source: 'youtube', id: v.id, ...(start ? { start } : {}), ...(end && (!start || end > start) ? { end } : {}) });
    } else if (v.source === 'drive') onChange({ ...keep, source: 'drive', id: v.id });
    else onChange({ ...keep, source: 'vimeo', url: v.url });
  };

  const applyTimes = (sText: string, eText: string) => {
    setStartText(sText); setEndText(eText);
    if (vc.source !== 'youtube' || !vc.id) return;
    const start = sText.trim() ? parseTime(sText) : null;
    const end = eText.trim() ? parseTime(eText) : null;
    if (sText.trim() && start == null) return setTimeError('Write the start time like 1:30');
    if (eText.trim() && (end == null || end < 1)) return setTimeError('Write the stop time like 3:45');
    if (start != null && end != null && end <= start) return setTimeError('The stop time must be after the start time');
    setTimeError(null);
    const next: C = { ...keep, source: 'youtube', id: vc.id };
    if (start) next.start = start;
    if (end) next.end = end;
    onChange(next);
  };

  const shown = current && current.source !== 'file' ? current : null;
  return (
    <div className="space-y-3" data-testid="video-editor">
      {current?.source === 'file' && (
        <div className="flex items-center gap-3 rounded-xl border border-ink-200 bg-ink-50 p-2.5 text-xs text-ink-600">
          <FileVideo className="h-5 w-5 shrink-0 text-brand-600" />
          <span className="min-w-0 flex-1">Uploaded video ({current.url.split('/').pop()}) — it keeps playing. Paste a link below to replace it.</span>
        </div>
      )}
      <Field label="Video link" hint="YouTube, Google Drive or Vimeo" error={error ?? undefined}>
        <Input value={link} onChange={(e) => applyLink(e.target.value)} placeholder="https://youtu.be/… or https://drive.google.com/file/d/…" inputMode="url" autoComplete="off" data-testid="video-link" />
      </Field>
      {shown && (
        <div className="flex items-center gap-3 rounded-xl border border-growth-200 bg-growth-50 p-2.5 text-sm text-growth-800" data-testid="video-found">
          {shown.source === 'youtube' && <img src={youtubeThumb(shown.id)} alt="" className="h-12 w-20 rounded object-cover" loading="lazy" />}
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <span>
            {shown.source === 'youtube' ? 'YouTube video found' : shown.source === 'drive' ? 'Google Drive video found' : 'Vimeo video found'}
            {shown.source === 'youtube' && vc.start ? ` · starts at ${formatTime(vc.start)}` : ''}
            {shown.source === 'youtube' && vc.end ? ` · stops at ${formatTime(vc.end)}` : ''}
          </span>
        </div>
      )}
      {shown?.source === 'youtube' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Start at (optional)" hint="e.g. 1:30"><Input value={startText} onChange={(e) => applyTimes(e.target.value, endText)} placeholder="0:00" inputMode="numeric" data-testid="video-start" /></Field>
          <Field label="Stop at (optional)" hint="Show only part of a long video" error={timeError ?? undefined}><Input value={endText} onChange={(e) => applyTimes(startText, e.target.value)} placeholder="end" inputMode="numeric" data-testid="video-end" /></Field>
        </div>
      )}
      <div className="space-y-1 rounded-xl bg-brand-50/60 p-3 text-xs text-ink-600">
        <p className="flex gap-1.5"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-600" /><span><strong>YouTube:</strong> {HELP_YOUTUBE}.</span></p>
        <p className="flex gap-1.5"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-600" /><span><strong>Google Drive:</strong> {HELP_DRIVE}</span></p>
        <p className="pl-5 text-ink-500">Video files can’t be uploaded here. Start and stop times work for YouTube only.</p>
      </div>
      <Input aria-label="Caption" value={vc.caption ?? ''} onChange={(e) => onChange({ ...c, caption: e.target.value })} placeholder="Caption (optional)" />
      <Field label="Transcript" hint="Recommended for accessibility and low-bandwidth learners"><Textarea rows={3} value={vc.transcript ?? ''} onChange={(e) => onChange({ ...c, transcript: e.target.value })} /></Field>
    </div>
  );
}
