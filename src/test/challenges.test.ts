import { describe, expect, it } from 'vitest';
import { ordinal } from '@/features/challenges/api';
import { buildMessage } from '../../api/src/mime';

describe('2.1 challenge board wording', () => {
  it('says 1st, 2nd, 3rd, 11th, 23rd', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });
});

describe('2.1 challenge email message', () => {
  const app = 'https://profjero-edupro.pages.dev';
  const m = { id: 7, to: 'learner@example.com', subject: 'Today’s challenge is open', text: 'Hi Ama,\n.\nPractice only', html: '<p>Hi</p>', unsubscribe_url: `${app}/email/unsubscribe?t=${'a'.repeat(64)}` };
  const raw = buildMessage('notify@gmail.com', m, app, new Date('2026-12-10T06:00:00Z'));
  it('has one-click unsubscribe headers pointing at the API', () => {
    expect(raw).toContain(`List-Unsubscribe: <${app}/api/email/unsubscribe?t=${'a'.repeat(64)}>`);
    expect(raw).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  });
  it('encodes a non-ASCII subject and sends text + HTML in base64', () => {
    expect(raw).toMatch(/^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/m);
    expect(raw).toContain('multipart/alternative');
    expect((raw.match(/Content-Transfer-Encoding: base64/g) ?? []).length).toBe(2);
    expect(raw).toContain('From: ProfJero Edu <notify@gmail.com>');
  });
  it('cannot be used to inject headers through the subject', () => {
    const evil = buildMessage('notify@gmail.com', { ...m, subject: 'Hi\r\nBcc: everyone@example.com' }, app);
    expect(evil).not.toMatch(/^Bcc:/m);
  });
});
