import nodemailer, { type Transporter } from 'nodemailer';

/**
 * Outgoing email. Off until SMTP is configured (e.g. a Microsoft 365 mailbox):
 *   SMTP_HOST=smtp.office365.com SMTP_PORT=587 SMTP_USER=lmp@fabtech.ae SMTP_PASS=... MAIL_FROM="Fabtech LMP <lmp@fabtech.ae>"
 * MAIL_TRANSPORT=json sends nothing and returns the message (used by tests).
 */
let cached: Transporter | null | undefined;

function transport(): Transporter | null {
  if (cached !== undefined) return cached;
  if (process.env.MAIL_TRANSPORT === 'json') return (cached = nodemailer.createTransport({ jsonTransport: true }));
  const host = process.env.SMTP_HOST;
  if (!host) return (cached = null);
  const port = Number(process.env.SMTP_PORT ?? 587);
  return (cached = nodemailer.createTransport({
    host, port, secure: (process.env.SMTP_SECURE ?? (port === 465 ? 'true' : 'false')) === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? '' } : undefined,
  }));
}

export const mailEnabled = () => transport() !== null;
export const mailFrom = () => process.env.MAIL_FROM ?? process.env.SMTP_USER ?? 'lmp@localhost';

export async function sendMail(m: { to: string; cc?: string; replyTo?: string; subject: string; text: string; attachments?: { filename: string; path: string; contentType?: string }[] }) {
  const t = transport();
  if (!t) throw new Error('Email sending is not set up');
  return t.sendMail({ from: mailFrom(), to: m.to, cc: m.cc || undefined, replyTo: m.replyTo || undefined, subject: m.subject, text: m.text, attachments: m.attachments });
}

/** Tests switch the transport through the environment; this forgets the cached one. */
export function resetMailer() {
  cached = undefined;
}
