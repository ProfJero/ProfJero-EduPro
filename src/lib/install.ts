/** "Install app" support: capture the browser's install prompt so we can offer it any time. */
type BIPEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

let deferred: BIPEvent | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function initInstallCapture() {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as BIPEvent; emit(); });
  window.addEventListener('appinstalled', () => { deferred = null; try { localStorage.setItem('pje:installed', '1'); } catch { /* ignore */ } emit(); });
}
export function onInstallChange(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
export const canPromptInstall = () => Boolean(deferred);
export function isInstalled() {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferred) return 'unavailable';
  const e = deferred;
  deferred = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  emit();
  return outcome;
}
export type Platform = 'ios' | 'android' | 'samsung' | 'desktop' | 'other';
export function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  if (/SamsungBrowser/.test(ua)) return 'samsung';
  if (/Android/.test(ua)) return 'android';
  if (/Windows|Macintosh|Linux|CrOS/.test(ua)) return 'desktop';
  return 'other';
}

/** Android browsers other than Chrome (Samsung Internet stays supported) can build old-style
 *  app packages that Android 15/16 block as "Unsafe app". We point those users to Chrome. */
export function isAndroidNonChrome(): boolean {
  const ua = navigator.userAgent;
  if (!/Android/i.test(ua) || /SamsungBrowser/.test(ua)) return false;
  const brands = (navigator as unknown as { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands?.map((b) => b.brand) ?? [];
  if (brands.includes('Google Chrome')) return false;
  const chromeLike = /Chrome\/\d+/.test(ua);
  const other = /; wv\)|EdgA|OPR|Opera|UCBrowser|MiuiBrowser|XiaoMi|HeyTapBrowser|YaBrowser|Firefox|DuckDuckGo|Brave|Vivaldi|FBAN|FBAV|Instagram|WhatsApp|PHX|Puffin|Silk|QQBrowser|baidu|Kiwi/i.test(ua);
  return !chromeLike || other;
}
/** Link that opens this page in Chrome on Android. */
export function chromeIntentUrl(href = location.href) {
  const u = new URL(href);
  return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(u.href)};end`;
}
