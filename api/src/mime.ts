// MIME building for challenge emails (kept apart from the socket code so it can be unit-tested).
export type OutMessage = { id: number; to: string; subject: string; text: string; html: string; unsubscribe_url?: string | null };
const te = new TextEncoder();
export const b64 = (s: string) => { let bin = ''; for (const b of te.encode(s)) bin += String.fromCharCode(b); return btoa(bin); };
const wrap76 = (s: string) => s.replace(/.{1,76}/g, (m) => `${m}\r\n`);
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const cleanHeader = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
export const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** Builds an RFC 5322 message: text + HTML, both base64, with one-click unsubscribe headers. */
export function buildMessage(from: string, m: OutMessage, appUrl: string, now = new Date()) {
  const boundary = `pje-${crypto.randomUUID()}`;
  const domain = from.split('@')[1] ?? 'gmail.com';
  const headers = [
    `From: ${encodeHeader('ProfJero Edu')} <${from}>`,
    `To: <${m.to}>`,
    `Subject: ${encodeHeader(cleanHeader(m.subject))}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    'Auto-Submitted: auto-generated',
    `X-Entity-Ref-ID: pje-${m.id}`,
  ];
  if (m.unsubscribe_url) {
    headers.push(`List-Unsubscribe: <${m.unsubscribe_url.replace('/email/unsubscribe?', '/api/email/unsubscribe?')}>`);
    headers.push('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  }
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(body))}`;
  return `${headers.join('\r\n')}\r\n\r\n${part('text/plain', m.text)}${part('text/html', m.html)}--${boundary}--\r\n`;
}

