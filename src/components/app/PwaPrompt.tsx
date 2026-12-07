import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';

let reloadPending = false;
let lastCheck = 0;

/**
 * Keeps installed copies up to date without a broken mix of old and new files:
 * the new service worker takes over immediately (skipWaiting + clientsClaim in sw.ts),
 * and the page reloads at the next safe moment — the next page change, or when the
 * app comes back to the foreground — never in the middle of a test.
 */
export function PwaUpdatePrompt() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    const update = registerSW({
      immediate: true,
      // Never reload on the spot (a learner may be mid-test): wait for a safe moment.
      onNeedReload() { reloadPending = true; },
      onRegisteredSW(_url, reg) {
        if (!reg) return;
        const check = () => {
          if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 30 * 60_000) return;
          lastCheck = Date.now();
          void reg.update().catch(() => undefined);
        };
        document.addEventListener('visibilitychange', check);
      },
    });
    void update;
    const onChange = () => { if (hadController) reloadPending = true; };
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    const onVisible = () => { if (reloadPending && document.visibilityState === 'visible' && !inTest()) location.reload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { navigator.serviceWorker.removeEventListener('controllerchange', onChange); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  useEffect(() => {
    if (reloadPending && !inTest()) location.reload();
  }, [pathname]);
  return null;
}

const inTest = () => /\/attempt\/|\/arena\/play\//.test(location.pathname);
