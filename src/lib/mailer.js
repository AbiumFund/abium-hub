import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { isEn, translate } from './i18n.js';

/**
 * Почта (DEV-24). Если в .env заданы SMTP_HOST и SMTP_USER/SMTP_PASS, письма уходят по-настоящему через SMTP
 * (TLS обязателен). Копия каждого письма всё равно кладётся в data/outbox/*.eml со статусом отправки —
 * админ видит её в панели «Исходящая почта». Без SMTP работает как раньше: только outbox.
 * send() не ждёт сервер: ошибка SMTP не ломает регистрацию или ответ поддержки, а пишется в лог и в .eml.
 */
export function createMailer({ outboxDir, from, smtp = null }, logger = console) {
  fs.mkdirSync(outboxDir, { recursive: true, mode: 0o700 });
  const transport = smtp?.host ? nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: !smtp.secure && !smtp.insecure,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
    tls: smtp.insecure ? { rejectUnauthorized: false } : { minVersion: 'TLSv1.2' },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  }) : null;
  const header = (v) => String(v).replace(/[\r\n]+/g, ' ').slice(0, 300);

  return {
    outboxDir,
    enabled: Boolean(transport),
    /** Отправка; возвращает промис (его можно не ждать). */
    send({ to, subject, text }) {
      // письмо с английской версии сайта уходит на английском (построчно по словарю)
      if (isEn()) { subject = translate(subject); text = String(text).split('\n').map((l) => translate(l)).join('\n'); }
      const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.eml`;
      const file = path.join(outboxDir, name);
      const eml = (status) => `X-Abium-Status: ${status}\nFrom: ${header(from)}\nTo: ${header(to)}\nSubject: ${header(subject)}\nDate: ${new Date().toUTCString()}\nContent-Type: text/plain; charset=utf-8\n\n${text}\n`;
      fs.writeFileSync(file, eml(transport ? 'sending' : 'outbox-only (SMTP не настроен)'), { mode: 0o600 });
      if (!transport) {
        logger.info?.(`[mail] ${subject} → ${to} (только outbox: SMTP не настроен)`);
        return Promise.resolve({ sent: false });
      }
      return transport.sendMail({ from, to: header(to), subject: header(subject), text })
        .then((info) => {
          fs.writeFileSync(file, eml(`sent ${info.messageId ?? ''}`.trim()), { mode: 0o600 });
          logger.info?.(`[mail] отправлено: ${subject} → ${to}`);
          return { sent: true };
        })
        .catch((err) => {
          fs.writeFileSync(file, eml(`failed: ${header(err.code ?? '')} ${header(err.message ?? err)}`), { mode: 0o600 });
          logger.error?.(`[mail] не отправлено: ${subject} → ${to}: ${err.code ?? ''} ${err.message ?? err}`);
          return { sent: false, error: err.message };
        });
    },
    /** Проверка соединения и входа на SMTP (для панели и команды на сервере). */
    async verify() {
      if (!transport) return { ok: false, error: 'SMTP не настроен (SMTP_HOST в .env)' };
      try { await transport.verify(); return { ok: true }; } catch (err) { return { ok: false, error: `${err.code ?? ''} ${err.message}`.trim() }; }
    },
    list(limit = 50) {
      return fs.readdirSync(outboxDir).filter((f) => f.endsWith('.eml')).sort().reverse().slice(0, limit)
        .map((f) => ({ name: f, content: fs.readFileSync(path.join(outboxDir, f), 'utf8') }));
    },
  };
}
