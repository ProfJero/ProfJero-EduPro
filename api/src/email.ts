// Phase 2.1 · Email through a dedicated Gmail account over SMTP (smtp.gmail.com:465, TLS from the first byte).
// The address and app password are Cloudflare secrets (GMAIL_USER, GMAIL_APP_PASSWORD), never in front-end code.
// The database decides who gets what (opt-in, class switch, daily cap); this file only sends what it is given.
import { connect } from 'cloudflare:sockets';
import type { Env } from './env';
import { HttpError, json, rpc, safeEqual } from './util';
import { ADDRESS, b64, buildMessage, type OutMessage } from './mime';
export type { OutMessage };

const HOST = 'smtp.gmail.com';
const PORT = 465;
const MAX_BATCH = 25;

type Result = { id: number; ok: boolean; error?: string };

const te = new TextEncoder();
const td = new TextDecoder();

/** One SMTP conversation over a TLS socket. Reads multi-line replies ("250-…" then "250 …"). */
class Smtp {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private buf = '';
  private constructor(private socket: Socket) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }
  static async open(timeoutMs = 10_000) {
    const socket = connect({ hostname: HOST, port: PORT }, { secureTransport: 'on', allowHalfOpen: false });
    const s = new Smtp(socket);
    await withTimeout(socket.opened, timeoutMs, 'Could not connect to smtp.gmail.com:465');
    await s.expect(220, timeoutMs);
    return s;
  }
  private async line(timeoutMs: number): Promise<string> {
    for (;;) {
      const i = this.buf.indexOf('\r\n');
      if (i >= 0) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 2); return l; }
      const { value, done } = await withTimeout(this.reader.read(), timeoutMs, 'The mail server stopped answering');
      if (done) throw new Error('The mail server closed the connection');
      this.buf += td.decode(value, { stream: true });
    }
  }
  async reply(timeoutMs = 15_000): Promise<{ code: number; text: string }> {
    const lines: string[] = [];
    for (;;) {
      const l = await this.line(timeoutMs);
      lines.push(l.slice(4));
      if (l.length < 4 || l[3] !== '-') return { code: Number(l.slice(0, 3)), text: lines.join(' ') };
    }
  }
  async expect(code: number, timeoutMs?: number) {
    const r = await this.reply(timeoutMs);
    if (r.code !== code) throw new SmtpError(r.code, r.text);
    return r;
  }
  async cmd(line: string, code: number) {
    await this.writer.write(te.encode(`${line}\r\n`));
    return this.expect(code);
  }
  async raw(data: string) { await this.writer.write(te.encode(data)); }
  async close() {
    try { await this.writer.write(te.encode('QUIT\r\n')); } catch { /* ignore */ }
    try { await this.socket.close(); } catch { /* ignore */ }
  }
}

class SmtpError extends Error {
  constructor(public code: number, text: string) { super(`${code} ${text}`.slice(0, 300)); }
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })]).finally(() => clearTimeout(t));
}

async function login(s: Smtp, user: string, pass: string) {
  await s.cmd('EHLO profjero-edupro.pages.dev', 250);
  await s.cmd(`AUTH PLAIN ${b64(`\u0000${user}\u0000${pass.replace(/\s+/g, '')}`)}`, 235);
}

/** Sends up to 25 messages over one connection. A failure on one message does not stop the others. */
export async function sendBatch(env: Env, messages: OutMessage[]): Promise<Result[]> {
  const user = env.GMAIL_USER; const pass = env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return messages.map((m) => ({ id: m.id, ok: false, error: 'Email is not configured (GMAIL_USER / GMAIL_APP_PASSWORD)' }));
  const appUrl = (env.APP_URL ?? 'https://profjero-edupro.pages.dev').replace(/\/$/, '');
  const out: Result[] = [];
  let s: Smtp | null = null;
  try {
    s = await Smtp.open();
    await login(s, user, pass);
    for (const m of messages) {
      if (!ADDRESS.test(m.to)) { out.push({ id: m.id, ok: false, error: 'Invalid address' }); continue; }
      try {
        await s.cmd(`MAIL FROM:<${user}>`, 250);
        await s.cmd(`RCPT TO:<${m.to}>`, 250);
        await s.cmd('DATA', 354);
        const data = buildMessage(user, m, appUrl).replace(/\r\n\./g, '\r\n..'); // dot-stuffing
        await s.raw(`${data}\r\n.\r\n`);
        await s.expect(250);
        out.push({ id: m.id, ok: true });
      } catch (e) {
        out.push({ id: m.id, ok: false, error: String((e as Error).message).slice(0, 300) });
        if (!(e instanceof SmtpError)) break; // the connection is gone; the rest stay queued for the next run
        try { await s.cmd('RSET', 250); } catch { break; }
      }
    }
  } catch (e) {
    const err = String((e as Error).message).slice(0, 300);
    for (const m of messages) if (!out.some((r) => r.id === m.id)) out.push({ id: m.id, ok: false, error: err });
  } finally {
    await s?.close();
  }
  // Anything not attempted (connection dropped) is reported as not sent, so the database retries it later.
  for (const m of messages) if (!out.some((r) => r.id === m.id)) out.push({ id: m.id, ok: false, error: 'Not attempted' });
  return out;
}

/** POST /api/email/send — called by the database (pg_net) with the worker secret. */
export async function sendRoute(req: Request, env: Env) {
  const secret = req.headers.get('x-worker-secret') ?? '';
  if (!env.WORKER_SECRET || !safeEqual(secret, env.WORKER_SECRET)) throw new HttpError(403, 'Forbidden');
  const body = (await req.json().catch(() => ({}))) as { messages?: OutMessage[] };
  const messages = (body.messages ?? []).slice(0, MAX_BATCH);
  if (!messages.length) return json({ sent: 0 });
  const results = await sendBatch(env, messages);
  const r = await rpc(env, null, 'email_report', { p_secret: env.WORKER_SECRET, p_results: results });
  return json({ sent: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, reported: r.ok });
}

/** POST /api/email/unsubscribe?t=… — one-click unsubscribe from mail apps (RFC 8058). */
export async function unsubscribeRoute(req: Request, env: Env) {
  const t = new URL(req.url).searchParams.get('t') ?? '';
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(t)) return json({ ok: false }, 400);
  const r = await rpc<{ ok: boolean }>(env, null, 'email_unsubscribe', { p_token: t });
  return json({ ok: r.ok && r.data?.ok === true }, r.ok ? 200 : 502);
}

/** GET /api/email/check — admin only: can we reach Gmail, and do the secrets log in? Sends nothing. */
export async function checkRoute(env: Env, isAdmin: boolean) {
  if (!isAdmin) throw new HttpError(403, 'Admins only');
  const started = Date.now();
  const steps: string[] = [];
  let s: Smtp | null = null;
  try {
    s = await Smtp.open();
    steps.push(`connected to ${HOST}:${PORT} with TLS`);
    const ehlo = await s.cmd('EHLO profjero-edupro.pages.dev', 250);
    steps.push(`EHLO ok${/AUTH[^ ]* .*PLAIN/.test(ehlo.text) ? ' (AUTH PLAIN offered)' : ''}`);
    if (env.GMAIL_USER && env.GMAIL_APP_PASSWORD) {
      await s.cmd(`AUTH PLAIN ${b64(`\u0000${env.GMAIL_USER}\u0000${env.GMAIL_APP_PASSWORD.replace(/\s+/g, '')}`)}`, 235);
      steps.push('signed in with GMAIL_USER and GMAIL_APP_PASSWORD');
    } else steps.push('GMAIL_USER / GMAIL_APP_PASSWORD not set yet (sign-in not tested)');
    return json({ ok: true, steps, ms: Date.now() - started, configured: Boolean(env.GMAIL_USER && env.GMAIL_APP_PASSWORD) });
  } catch (e) {
    return json({ ok: false, steps, error: String((e as Error).message).slice(0, 300), ms: Date.now() - started }, 200);
  } finally {
    await s?.close();
  }
}
