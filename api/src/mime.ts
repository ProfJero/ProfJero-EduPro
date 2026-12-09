// MIME building for challenge emails (kept apart from the socket code so it can be unit-tested).
export type OutMessage = { id: number; to: string; subject: string; text: string; html: string; unsubscribe_url?: string | null };
const te = new TextEncoder();
export const b64 = (s: string) => { let bin = ''; for (const b of te.encode(s)) bin += String.fromCharCode(b); return btoa(bin); };
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
/** Quoted-printable (RFC 2045): ordinary mail encodes readable text this way rather than base64. */
export function qp(s: string) {
  const lines = s.replace(/\r?\n/g, '\n').split('\n').map((line) => {
    let out = '';
    const bytes = te.encode(line);
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      const last = i === bytes.length - 1;
      const plain = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && !last);
      out += plain ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
    // soft line breaks at 75 characters, never splitting an =XX escape
    const parts: string[] = [];
    while (out.length > 75) {
      let cut = 75;
      const eq = out.lastIndexOf('=', cut - 1);
      if (eq > cut - 3) cut = eq;
      parts.push(`${out.slice(0, cut)}=`);
      out = out.slice(cut);
    }
    parts.push(out);
    return parts.join('\r\n');
  });
  return `${lines.join('\r\n')}\r\n`;
}
export const SENDER_NAME = 'ProfJero EduPro';
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const cleanHeader = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
export const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** Builds an RFC 5322 message: text + HTML, both base64, with one-click unsubscribe headers. */
export function buildMessage(from: string, m: OutMessage, now = new Date()) {
  const boundary = `pje-${crypto.randomUUID()}`;
  const domain = from.split('@')[1] ?? 'gmail.com';
  const headers = [
    `From: ${encodeHeader(SENDER_NAME)} <${from}>`,
    `Reply-To: ${encodeHeader(SENDER_NAME)} <${from}>`,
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
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${qp(body)}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(cleanHeader(m.subject))}</title></head>`
    + `<body style="margin:0;padding:16px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#111827;background:#ffffff">${m.html}</body></html>`;
  return `${headers.join('\r\n')}\r\n\r\n${part('text/plain', m.text)}${part('text/html', html)}--${boundary}--\r\n`;
}

