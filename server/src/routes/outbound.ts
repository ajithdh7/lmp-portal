import { Router, type Request } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { one, pool } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { mailEnabled, sendMail } from '../mailer.js';
import { loadPO } from './pos.js';

/** Booking requests to forwarders and supplier links, by LMP email or prepared in Outlook. Mounted under /api/pos. */
export const outboundRouter = Router();
const lo = requirePermission('shipment:update');

const d = (v: string | null) => (v ? new Date(v + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'to be advised');

/** Public address of the web app, for links in emails. */
function appUrl(req: Request) {
  const env = process.env.PUBLIC_URL?.replace(/\/$/, '');
  if (env) return env;
  const origin = req.get('origin');
  if (origin && /^https?:\/\/[^/]+$/.test(origin)) return origin;
  return `${req.protocol}://${req.get('host')}`;
}

async function sender(userId: number) {
  return (await one('SELECT name, email FROM users WHERE id = $1', [userId]))!;
}

async function bookingMessage(poId: number, bookingId: number, userId: number) {
  const b = await one(
    `SELECT b.*, f.name AS ff_name, f.contact_name, f.email AS ff_email, p.po_number, p.vendor, p.incoterms, p.project_code,
       pc.seq AS consignment_seq, pc.weight, (SELECT count(*) FROM po_consignments WHERE po_id = p.id)::int AS cons_total
     FROM freight_bookings b JOIN freight_forwarders f ON f.id = b.forwarder_id JOIN purchase_orders p ON p.id = b.po_id
     LEFT JOIN po_consignments pc ON pc.id = b.consignment_id WHERE b.id = $1 AND b.po_id = $2`, [bookingId, poId]);
  if (!b) throw notFound('Booking');
  if (b.status !== 'Requested') throw new HttpError(400, 'Only an open booking request can be sent');
  const me = await sender(userId);
  const ship = b.consignment_seq ? ` (consignment ${b.consignment_seq} of ${b.cons_total})` : '';
  const subject = `Freight booking request: ${b.po_number}${ship} · ${b.mode} · ${b.origin} to ${b.destination}`;
  const text = [
    `Dear ${b.contact_name || b.ff_name} team,`,
    '',
    `Please arrange ${b.mode.toLowerCase()} freight for the shipment below and confirm the booking reference, ${b.mode === 'Air' ? 'flight' : 'vessel'}, ETD and ETA.`,
    '',
    `PO number: ${b.po_number}${ship}`,
    `Supplier: ${b.vendor}`,
    `Incoterm: ${b.incoterms}`,
    `Mode: ${b.mode}`,
    `Origin: ${b.origin}`,
    `Destination: ${b.destination}`,
    `Cargo ready date: ${d(b.cargo_ready_date)}`,
    `Cargo details: ${b.cargo_details || '-'}`,
    '',
    'Kind regards,',
    me.name,
    'Logistics, Fabtech Engineering LLC',
  ].join('\n');
  return { kind: 'booking_request' as const, booking_id: b.id, notice_id: null, to: b.ff_email as string, cc: me.email as string, subject, text,
    missing: b.ff_email ? '' : `${b.ff_name} has no email in the forwarder registry` };
}

async function supplierMessage(req: Request, poId: number, noticeId: number, userId: number) {
  const n = await one(
    `SELECT n.*, p.po_number, p.vendor, p.incoterms, pc.seq AS consignment_seq,
       (SELECT count(*) FROM po_consignments WHERE po_id = p.id)::int AS cons_total
     FROM supplier_notifications n JOIN purchase_orders p ON p.id = n.po_id LEFT JOIN po_consignments pc ON pc.id = n.consignment_id
     WHERE n.id = $1 AND n.po_id = $2`, [noticeId, poId]);
  if (!n) throw notFound('Supplier notification');
  if (!['Awaiting Supplier', 'Correction Requested'].includes(n.status)) throw new HttpError(400, 'Only an open supplier link can be sent');
  const me = await sender(userId);
  const ship = n.consignment_seq ? ` (consignment ${n.consignment_seq} of ${n.cons_total})` : '';
  const url = `${appUrl(req)}/supplier/${n.token}`;
  const subject = n.status === 'Correction Requested'
    ? `Correction needed: shipment details for ${n.po_number}${ship}`
    : `Shipment details requested: ${n.po_number}${ship}`;
  const text = [
    `Dear ${n.vendor} team,`,
    '',
    n.status === 'Correction Requested'
      ? `Please correct the shipment details for our ${n.po_number}${ship}: ${n.review_note}`
      : `Under ${n.incoterms} you arrange the freight for our ${n.po_number}${ship}. Please submit the shipping date, BL/AWB number, ETD, ETA and vessel/flight, and attach the shipping documents (5 MB in total).`,
    '',
    `Submit here (no login needed): ${url}`,
    `The link is valid until ${new Date(n.expires_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}.`,
    '',
    'Kind regards,',
    me.name,
    'Logistics, Fabtech Engineering LLC',
  ].join('\n');
  return { kind: 'supplier_link' as const, booking_id: null, notice_id: n.id, to: n.supplier_email as string, cc: me.email as string, subject, text,
    missing: n.supplier_email ? '' : 'No supplier email on this link' };
}

const build = (req: Request, kind: string, poId: number, refId: number) =>
  kind === 'bookings' ? bookingMessage(poId, refId, req.user!.id) : supplierMessage(req, poId, refId, req.user!.id);

const kindParam = (k: string) => {
  if (k !== 'bookings' && k !== 'supplier-links') throw notFound('Message');
  return k;
};

// Preview of the message, and whether LMP can send it itself.
outboundRouter.get('/:id/:kind/:ref/message', lo, async (req, res) => {
  const m = await build(req, kindParam(req.params.kind as string), Number(req.params.id), Number(req.params.ref));
  res.json({ to: m.to, cc: m.cc, subject: m.subject, body: m.text, missing: m.missing, can_send: mailEnabled() });
});

const sendSchema = z.object({
  method: z.enum(['lmp_email', 'outlook']),
  to: z.union([z.literal(''), z.string().trim().email('Enter a valid recipient email')]).optional(),
});

/**
 * method lmp_email: LMP sends it now. method outlook: the user opens it in their own mail app; LMP records
 * that it was prepared (it cannot see whether it was actually sent).
 */
outboundRouter.post('/:id/:kind/:ref/message', lo, async (req, res) => {
  const poId = Number(req.params.id);
  const b = sendSchema.parse(req.body);
  const m = await build(req, kindParam(req.params.kind as string), poId, Number(req.params.ref));
  const to = b.to || m.to;
  if (b.method === 'lmp_email' && !to) throw new HttpError(400, m.missing || 'Enter the recipient email');
  if (b.method === 'lmp_email' && !mailEnabled()) throw new HttpError(400, 'Email sending is not set up yet. Use "Open in Outlook" for now.');
  let status = 'prepared', error = '';
  if (b.method === 'lmp_email') {
    try {
      await sendMail({ to, cc: m.cc, replyTo: m.cc, subject: m.subject, text: m.text });
      status = 'sent';
    } catch (e) {
      status = 'failed';
      error = (e as Error).message.slice(0, 500);
    }
  }
  await pool.query(
    `INSERT INTO outbound_messages (po_id, booking_id, notice_id, kind, method, status, to_addr, cc_addr, subject, body, error, sent_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [poId, m.booking_id, m.notice_id, m.kind, b.method, status, to, m.cc, m.subject, m.text, error, req.user!.id],
  );
  if (status === 'failed') throw new HttpError(502, `The email could not be sent: ${error}. Nothing was delivered; try again or use Outlook.`);
  res.json(await loadPO(poId));
});
