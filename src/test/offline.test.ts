import { describe, expect, it } from 'vitest';
import { OFFLINE_IMAGE_T, isOfflineCapable, offlineImageUrl } from '@/lib/media';
import { fmtMb } from '@/lib/offline/store';

describe('3.1 offline images are phone-sized', () => {
  it('asks Cloudinary for an 800 px, automatic quality and format version', () => {
    expect(OFFLINE_IMAGE_T).toBe('w_800,c_limit,q_auto,f_auto');
    expect(offlineImageUrl('https://res.cloudinary.com/demo/image/upload/v1/lessons/leaf.jpg'))
      .toBe('https://res.cloudinary.com/demo/image/upload/w_800,c_limit,q_auto,f_auto/v1/lessons/leaf.jpg');
  });
  it('leaves other images alone (they stay online-only)', () => {
    expect(isOfflineCapable('https://example.com/leaf.jpg')).toBe(false);
    expect(isOfflineCapable('https://res.cloudinary.com/demo/video/upload/v1/clip.mp4')).toBe(false);
    expect(offlineImageUrl('https://example.com/leaf.jpg')).toBe('https://example.com/leaf.jpg');
  });
});

describe('download sizes', () => {
  it('shows nothing used as 0 MB, small sizes in KB and larger ones in MB', () => {
    expect(fmtMb(0)).toBe('0 MB');
    expect(fmtMb(300)).toBe('1 KB');
    expect(fmtMb(40 * 1024)).toBe('40 KB');
    expect(fmtMb(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(fmtMb(50 * 1024 * 1024)).toBe('50 MB');
  });
});
