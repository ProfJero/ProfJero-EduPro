import { describe, expect, it } from 'vitest';
import { ordinal } from '@/features/challenges/api';
import { buildMessage, qp } from '../../api/src/mime';

describe('2.1 challenge board wording', () => {
  it('says 1st, 2nd, 3rd, 11th, 23rd', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });
});

describe('2.1 challenge email message', () => {
  const app = 'https://profjero-edupro.pages.dev';
  const m = { id: 7, to: 'learner@example.com', subject: 'Today’s challenge is open', text: 'Hi Ama,\n.\nPractice only', html: '<p>Hi</p>', unsubscribe_url: `${app}/email/unsubscribe?t=${'a'.repeat(64)}` };
  const raw = buildMessage('notify@gmail.com', m, new Date('2026-12-10T06:00:00Z'));
  it('has one-click unsubscribe headers pointing at the API', () => {
    expect(raw).toContain(`List-Unsubscribe: <${app}/api/email/unsubscribe?t=${'a'.repeat(64)}>`);
    expect(raw).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  });
  it('encodes a non-ASCII subject and sends a plain-text and an HTML part, quoted-printable', () => {
    expect(raw).toMatch(/^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/m);
    expect(raw).toContain('multipart/alternative');
    expect(raw).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(raw).toContain('Content-Type: text/html; charset=UTF-8');
    expect((raw.match(/Content-Transfer-Encoding: quoted-printable/g) ?? []).length).toBe(2);
    expect(raw).not.toContain('base64');
    expect(raw).toContain('<!doctype html><html lang=3D"en">');
    expect(raw).not.toMatch(/<img/i);
  });
  it('comes from "ProfJero EduPro" with a Reply-To of the same address', () => {
    expect(raw).toMatch(/^From: ProfJero EduPro <notify@gmail.com>$/m);
    expect(raw).toMatch(/^Reply-To: ProfJero EduPro <notify@gmail.com>$/m);
  });
  it('quoted-printable decodes back to the same text, with no line over 76 characters', () => {
    const text = `Hi Ama,\nYour Computing challenge = 5 questions — open until 21:00.  \n${'x'.repeat(200)}\nÉ ${'ü'.repeat(40)}`;
    const enc = qp(text);
    expect(enc.split('\r\n').every((l) => l.length <= 76)).toBe(true);
    const bytes = enc.replace(/=\r\n/g, '').replace(/\r\n$/, '').replace(/\r\n/g, '\n');
    const raw8 = Uint8Array.from(bytes.replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0));
    expect(new TextDecoder().decode(raw8)).toBe(text);
  });
  it('cannot be used to inject headers through the subject', () => {
    const evil = buildMessage('notify@gmail.com', { ...m, subject: 'Hi\r\nBcc: everyone@example.com' });
    expect(evil).not.toMatch(/^Bcc:/m);
  });
});
