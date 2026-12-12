import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BookOpen, CloudOff, Library, Trash2, Upload } from 'lucide-react';
import { Alert, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, useToast } from '@/components/ui';
import { fromNow } from '@/lib/dates';
import { useAuth } from '@/features/authentication/AuthProvider';
import { fmtMb, readHandIns, removeAllDownloads, removeDownload, type QueuedHandIn } from '@/lib/offline/store';
import { useOfflineLimit } from '@/lib/offline/download';
import { useDownloads } from './DownloadButton';
import { isIOS } from '@/features/assessments/integrity';
import { isStandalone } from '@/lib/push';

/** Hand-ins kept on this phone until they reach the server. */
export function useQueuedHandIns() {
  const { user } = useAuth();
  const [list, setList] = useState<QueuedHandIn[]>(() => (user ? readHandIns(user.id) : []));
  useEffect(() => {
    if (!user) return;
    const read = () => setList(readHandIns(user.id));
    read();
    window.addEventListener('pje-handins', read);
    window.addEventListener('online', read);
    return () => { window.removeEventListener('pje-handins', read); window.removeEventListener('online', read); };
  }, [user]);
  return list;
}

/** Settings › Offline: space used, every download (remove one or all) and hand-ins waiting to be sent. */
export function OfflineSettings() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const limit = useOfflineLimit();
  const downloads = useDownloads();
  const waiting = useQueuedHandIns();
  const [clearing, setClearing] = useState(false);
  const items = [...(downloads.data ?? [])].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  const used = items.reduce((s, i) => s + i.bytes, 0);
  const cap = limit.maxMb * 1024 * 1024;
  const pct = Math.min(100, Math.round((used / cap) * 100));
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['offline-index'] }); void qc.invalidateQueries({ queryKey: ['offline-saved'] }); };
  if (!user) return null;
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Downloads on this phone" description="Lessons and courses you can open without internet. They are removed when you sign out." />
        <CardBody className="space-y-4">
          {isIOS() && !isStandalone() && <div data-testid="offline-ios-note"><Alert tone="info">On iPhone, add ProfJero EduPro to your Home Screen so downloads aren’t removed after a week without use.</Alert></div>}
          <div>
            <div className="flex items-baseline justify-between text-sm"><span className="font-semibold" data-testid="offline-used">{fmtMb(used)} of {limit.maxMb} MB used</span><span className="text-ink-500">{pct}%</span></div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-ink-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Space used by downloads">
              <div className="h-full rounded-full bg-brand-600" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-ink-500">When a new download doesn’t fit, the oldest downloads are removed first. Pictures are saved phone-sized; videos stay online.</p>
          </div>
          {items.length ? (
            <ul className="divide-y divide-ink-100" data-testid="offline-downloads">
              {items.map((i) => (
                <li key={i.key} className="flex items-center gap-3 py-3">
                  {i.kind === 'course' ? <Library className="h-5 w-5 shrink-0 text-brand-600" /> : <BookOpen className="h-5 w-5 shrink-0 text-brand-600" />}
                  <Link to={i.kind === 'course' ? `/learn/courses/${i.courseId}` : `/learn/courses/${i.courseId}/lessons/${i.lessonIds[0]}`} className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{i.title}</span>
                    <span className="block truncate text-xs text-ink-500">{i.kind === 'course' ? `Course · ${i.lessonIds.length} lessons` : i.courseTitle} · {fmtMb(i.bytes)} · {fromNow(i.savedAt)}</span>
                  </Link>
                  <Button variant="ghost" size="icon" aria-label={`Remove ${i.title}`} onClick={async () => { await removeDownload(user.id, i.key); refresh(); toast.info('Download removed'); }}><Trash2 className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          ) : <EmptyState icon={<CloudOff className="h-6 w-6" />} title="Nothing downloaded yet" description="Open a course or lesson and tap “Download”." className="border-0" />}
          {items.length > 0 && <Button variant="outline" className="text-red-700" leftIcon={<Trash2 className="h-4 w-4" />} onClick={() => setClearing(true)}>Remove all downloads</Button>}
        </CardBody>
      </Card>
      {waiting.length > 0 && (
        <Card>
          <CardHeader title="Waiting to be sent" description="Answers handed in without internet. They are sent by themselves when you are back online." />
          <CardBody>
            <ul className="divide-y divide-ink-100" data-testid="offline-waiting">
              {waiting.map((w) => (
                <li key={`${w.kind}:${w.id}`} className="flex items-center gap-3 py-2.5 text-sm"><Upload className="h-4 w-4 text-sun-600" /><span className="flex-1 font-medium">{w.title}</span><span className="text-xs text-ink-500">{w.kind === 'challenge' ? 'Daily challenge' : 'Practice quiz'} · {fromNow(new Date(w.at).toISOString())}</span></li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}
      <ConfirmDialog open={clearing} onOpenChange={setClearing} tone="danger" confirmLabel="Remove all" title="Remove every download from this phone?"
        description="Your notes, progress and answers waiting to be sent are not affected." onConfirm={async () => {
          await removeAllDownloads(user.id); setClearing(false); refresh(); toast.info('All downloads removed');
        }} />
    </div>
  );
}
