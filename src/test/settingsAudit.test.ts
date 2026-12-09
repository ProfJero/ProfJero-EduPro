import { describe, expect, it } from 'vitest';
import { settingSentence } from '@/features/administration/auditText';

describe('settings audit sentences', () => {
  it('feature switches', () => {
    expect(settingSentence('features.quiz_integrity', { op: 'update', from: false, to: true, by: 'user', by_name: 'Ama Admin' }))
      .toBe('Quiz integrity switched on by Ama Admin');
    expect(settingSentence('features.live_monitor', { op: 'update', from: true, to: false, by: 'system', via: 'postgres' }))
      .toBe('Live monitor switched off by the system (postgres)');
  });
  it('limits compare the values that apply, using the defaults for an empty object', () => {
    expect(settingSentence('limits.ai', { op: 'update', from: {}, to: { per_user_day: 10 }, by: 'user', by_name: 'Kofi' }))
      .toBe('AI Companion & Resource Studio limits changed: Questions per learner per day 20 → 10 by Kofi');
    expect(settingSentence('limits.uploads', { op: 'update', from: {}, to: { enabled: false }, by: 'user', by_name: '' }))
      .toBe('File uploads (Cloudinary) switched off by an admin');
  });
  it('integrity defaults and other settings', () => {
    expect(settingSentence('integrity.defaults', { op: 'update', from: { leave_limit: 3, watermark: true }, to: { leave_limit: 5, watermark: true }, by: 'user', by_name: 'Ama' }))
      .toBe('Quiz integrity defaults changed: leave limit 3 → 5 by Ama');
    expect(settingSentence('brand.name', { op: 'update', from: 'Old', to: 'New', by: 'user', by_name: 'Ama' }))
      .toBe('Setting brand.name changed: “Old” → “New” by Ama');
    expect(settingSentence('app.release_notes', { op: 'update', from: [], to: { too_large_to_log: true, chars: 5000 }, by: 'user', by_name: 'Ama' }))
      .toBe('Setting app.release_notes changed (too long to show) by Ama');
    expect(settingSentence('brand.name', { op: 'delete', from: 'Old', to: null, by: 'system' })).toBe('Setting brand.name removed by the system');
  });
});
