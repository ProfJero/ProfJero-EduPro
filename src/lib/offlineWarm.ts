/** Make sure the code a page needs is in the offline cache, even when it was downloaded before the
 *  service worker started (first visit). Used by the labs so they open offline next time. */
let done = false;
export function warmOfflineCache() {
  if (done || typeof window === 'undefined' || !('serviceWorker' in navigator) || !('caches' in window)) return;
  done = true;
  void navigator.serviceWorker.ready.then(async () => {
    const urls = performance.getEntriesByType('resource').map((e) => e.name)
      .filter((u) => { try { const x = new URL(u); return x.origin === location.origin && x.pathname.startsWith('/assets/') && /\.(js|css)$/.test(x.pathname); } catch { return false; } });
    if (!urls.length) return;
    const cache = await caches.open('app-chunks'); // same cache the service worker serves /assets/ from
    await Promise.all([...new Set(urls)].map(async (u) => { if (!(await cache.match(u))) await cache.add(u).catch(() => undefined); }));
  }).catch(() => undefined);
}
