import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CloudDownload } from 'lucide-react';
import { Button, ConfirmDialog, useToast } from '@/components/ui';
import { errorMessage } from '@/lib/utils';
import { useAuth } from '@/features/authentication/AuthProvider';
import { useOnline } from '@/components/app/ConnectionBanner';
import { fmtMb, readIndex, removeDownload, usedBytes } from '@/lib/offline/store';
import { saveDownload, useOfflineLimit, type PreparedDownload } from '@/lib/offline/download';

/** Everything downloaded on this phone (for badges and Settings › Offline). Reads the phone only. */
export function useDownloads() {
  const { user } = useAuth();
  return useQuery({ queryKey: ['offline-index', user?.id], enabled: Boolean(user), staleTime: Infinity, networkMode: 'always', queryFn: () => readIndex(user!.id) });
}

/** "Download" for a lesson or a whole course: shows the size first, then saves text, Key points and phone-sized images. */
export function DownloadButton({ itemKey, what, prepare, size = 'sm' }: { itemKey: string; what: 'lesson' | 'course'; prepare: () => Promise<PreparedDownload>; size?: 'sm' | 'md' }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const online = useOnline();
  const limit = useOfflineLimit();
  const downloads = useDownloads();
  const [checking, setChecking] = useState(false);
  const [plan, setPlan] = useState<{ p: PreparedDownload; used: number } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const mine = downloads.data?.find((i) => i.key === itemKey);
  const cap = limit.maxMb * 1024 * 1024;
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['offline-index'] }); void qc.invalidateQueries({ queryKey: ['offline-saved'] }); };

  if (!user) return null;
  if (mine) {
    return (
      <>
        <Button size={size} variant="ghost" leftIcon={<CheckCircle2 className="h-4 w-4 text-growth-600" />} onClick={() => setRemoving(true)} data-testid="download-done">
          Downloaded · {fmtMb(mine.bytes)}
        </Button>
        <ConfirmDialog open={removing} onOpenChange={setRemoving} tone="danger" confirmLabel="Remove download" title={`Remove this ${what} from the phone?`}
          description="You can download it again when you have internet." onConfirm={async () => {
            await removeDownload(user.id, itemKey); setRemoving(false); refresh(); toast.info('Download removed');
          }} />
      </>
    );
  }
  const check = async () => {
    setChecking(true);
    try { setPlan({ p: await prepare(), used: await usedBytes(user.id) }); }
    catch (e) { toast.error('Could not check the size', errorMessage(e)); }
    finally { setChecking(false); }
  };
  const go = async () => {
    if (!plan) return;
    setSaving('Saving…');
    try {
      const removed = await saveDownload(user.id, plan.p, cap, (d, t) => setSaving(`Saving pictures ${d} of ${t}…`));
      refresh();
      toast.success(what === 'course' ? 'Course downloaded' : 'Lesson downloaded', removed.length ? `To make room, these older downloads were removed: ${removed.join(', ')}.` : 'You can open it without internet.');
      setPlan(null);
    } catch (e) { toast.error('Download failed', errorMessage(e)); }
    finally { setSaving(null); }
  };
  const total = plan ? plan.p.textBytes + plan.p.imageBytes : 0;
  const pics = plan?.p.item.images.length ?? 0;
  return (
    <>
      <Button size={size} variant="ghost" leftIcon={<CloudDownload className="h-4 w-4" />} loading={checking} disabled={!online || !limit.enabled} data-online-only
        title={!limit.enabled ? 'Downloads are paused for now' : undefined} onClick={() => void check()} data-testid={`download-${what}`}>
        {what === 'course' ? 'Download course' : 'Download'}
      </Button>
      <ConfirmDialog open={Boolean(plan)} onOpenChange={(o) => { if (!o && !saving) setPlan(null); }} confirmLabel={saving ?? `Download ${fmtMb(total)}`} loading={Boolean(saving)}
        title={`Download this ${what}?`} onConfirm={() => void go()}
        description={plan ? (
          <span className="block space-y-2" data-testid="download-size">
            <span className="block">About <strong>{fmtMb(total)}</strong>{what === 'course' ? ` for ${plan.p.lessons.length} lesson${plan.p.lessons.length === 1 ? '' : 's'}` : ''}: text and Key points {fmtMb(plan.p.textBytes)}{pics ? `, ${pics} picture${pics === 1 ? '' : 's'} ${fmtMb(plan.p.imageBytes)} (phone-sized)` : ''}.</span>
            <span className="block">Videos stay online. This phone keeps up to {limit.maxMb} MB of downloads ({fmtMb(plan.used)} used); the oldest are removed first if needed.</span>
          </span>
        ) : undefined} />
    </>
  );
}
