import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { WifiOff, Wifi } from 'lucide-react';
import { useFeature } from '@/lib/features';

export function useOnline() {
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function ConnectionBanner() {
  const online = useOnline();
  const offlineMode = useFeature('offline_mode').on;
  // 3.1: anything marked data-online-only is greyed out and can't be tapped while offline (see index.css).
  useEffect(() => {
    document.documentElement.classList.toggle('is-offline', offlineMode && !online);
  }, [online, offlineMode]);
  const [showBack, setShowBack] = useState(false);
  const [wasOffline, setWasOffline] = useState(false);
  useEffect(() => {
    if (!online) setWasOffline(true);
    else if (wasOffline) {
      setShowBack(true);
      const t = setTimeout(() => setShowBack(false), 3500);
      return () => clearTimeout(t);
    }
  }, [online, wasOffline]);
  if (online && !showBack) return null;
  return (
    <div role="status" className={online ? 'bg-growth-600 text-white' : 'bg-ink-950 text-white'}>
      <div className={offlineMode && !online ? 'container-page flex items-center gap-2 py-1.5 text-xs sm:text-sm' : 'container-page flex items-center gap-2 py-2 text-sm'}>
        {online ? <Wifi className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />}
        {online ? 'Back online — syncing your progress.' : offlineMode
          ? <span data-testid="offline-bar">You’re offline — showing downloaded lessons. <Link to="/settings?tab=offline" className="font-semibold underline underline-offset-2">My downloads</Link></span>
          : 'You are offline. Saved lessons are still available; progress will sync when you reconnect.'}
      </div>
    </div>
  );
}
