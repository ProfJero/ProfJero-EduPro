import { afterEach, describe, expect, it, vi } from 'vitest';
import '@/lib/polyfills';
import { chromeIntentUrl, isAndroidNonChrome } from '@/lib/install';

const setUA = (ua: string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
afterEach(() => vi.restoreAllMocks());

describe('Android install guidance', () => {
  it('recognises Chrome and Samsung Internet as safe', () => {
    setUA('Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36');
    expect(isAndroidNonChrome()).toBe(false);
    setUA('Mozilla/5.0 (Linux; Android 14; SM-A146B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36');
    expect(isAndroidNonChrome()).toBe(false);
  });
  it('flags other Android browsers and in-app web views', () => {
    for (const ua of [
      'Mozilla/5.0 (Linux; Android 15; Infinix X6833B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 PHX/14.4',
      'Mozilla/5.0 (Linux; Android 13; TECNO) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0 Mobile Safari/537.36 OPR/80.0',
      'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
    ]) { setUA(ua); expect(isAndroidNonChrome(), ua).toBe(true); }
  });
  it('never flags iPhones or desktops', () => {
    setUA('Mozilla/5.0 (iPhone; CPU iPhone OS 15_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1');
    expect(isAndroidNonChrome()).toBe(false);
  });
  it('builds a Chrome intent link with a fallback', () => {
    const u = chromeIntentUrl('https://profjero-edupro.pages.dev/learn?x=1');
    expect(u).toMatch(/^intent:\/\/profjero-edupro\.pages\.dev\/learn\?x=1#Intent;scheme=https;package=com\.android\.chrome;/);
  });
});

describe('polyfills', () => {
  it('provide modern array helpers and randomUUID', () => {
    expect([1, 2, 3].at(-1)).toBe(3);
    expect([1, 2, 3, 4].findLast((n) => n % 2 === 1)).toBe(3);
    expect(crypto.randomUUID()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
