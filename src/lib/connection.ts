/**
 * 3.1: is the internet actually reachable? A phone can say it is connected (wifi with no internet, mobile data on but
 * the bundle used up) while every request fails. With Offline mode on, a request that fails for network reasons marks
 * the app offline, exactly as if the phone had said so (the same 'offline'/'online' events), and any later successful
 * request marks it online again. While marked offline this way, one small check runs every 30 seconds, only while the
 * app is on screen, so the app notices when the connection comes back; it stops as soon as it is back.
 */
// (Reads the switch the device last saw, like rememberedOn in features.ts, without importing it.)
const offlineModeOn = () => { try { return (JSON.parse(localStorage.getItem('pj-features') ?? '{}') as Record<string, boolean>).offline_mode === true; } catch { return false; } };

let reachable = true;
let probe: number | undefined;

export function isOnline() {
  return (typeof navigator === 'undefined' || navigator.onLine) && reachable;
}

function setReachable(v: boolean) {
  if (reachable === v) return;
  reachable = v;
  if (v) {
    window.clearInterval(probe); probe = undefined;
    if (navigator.onLine) window.dispatchEvent(new Event('online'));
  } else {
    window.dispatchEvent(new Event('offline'));
    probe = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      void fetch('/api/health', { cache: 'no-store' }).then((r) => { if (r.status < 500) setReachable(true); }, () => undefined);
    }, 30_000);
  }
}

// The phone itself saying it is back online: trust it, and let the next request confirm.
if (typeof window !== 'undefined') window.addEventListener('online', () => { if (!reachable && navigator.onLine) { reachable = true; window.clearInterval(probe); probe = undefined; } });

const isNetworkFailure = (e: unknown) => e instanceof TypeError || (e instanceof Error && /fetch|network|load failed/i.test(e.message));

/** The fetch the Supabase client uses: notes whether requests are getting through. */
export const trackedFetch: typeof fetch = (input, init) =>
  fetch(input, init).then(
    (r) => { setReachable(true); return r; },
    (e: unknown) => {
      const aborted = e instanceof DOMException && e.name === 'AbortError';
      if (!aborted && isNetworkFailure(e) && navigator.onLine && offlineModeOn()) setReachable(false);
      throw e;
    },
  );
