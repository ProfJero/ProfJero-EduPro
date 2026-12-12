import { Zap } from 'lucide-react';
import { ButtonLink } from '@/components/ui';
import { KIND_LABEL, useRunningInClass } from './api';

/** "Join" banner on the class page while a live activity runs (one small request, only with the switch on). */
export function LiveBanner({ classId }: { classId: string }) {
  const running = useRunningInClass(classId);
  const a = running.data;
  if (!a) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50 p-4" data-testid="live-banner">
      <p className="flex items-center gap-2 font-semibold text-brand-800"><Zap className="h-5 w-5" />{KIND_LABEL[a.kind]} now: {a.title}</p>
      <ButtonLink to={`/learn/activity/${a.id}`} data-testid="live-join">Join</ButtonLink>
    </div>
  );
}
