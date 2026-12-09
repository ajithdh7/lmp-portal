import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, pool, query, tx, type Db } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { ruleFor } from '../followup.js';
import { mailEnabled, sendMail } from '../mailer.js';
import { filePath, isAllowedMime, saveFile } from '../storage.js';
import { loadPO } from './pos.js';

/** Request for quotation to several approved forwarders at once, with the packing list. Mounted under /api/pos. */
export const rfqRouter = Router();
const lo = requirePermission('shipment:update');
export const RFQ_ATTACH_MB = 10;
const packingUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: RFQ_ATTACH_MB * 1024 * 1024, files: 1 } });
const withFile = (req: Request, res: Response, next: NextFunction) =>
  packingUpload.single('packing_list')(req, res, (err: any) =>
    next(err?.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, `The packing list must be ${RFQ_ATTACH_MB} MB or smaller`) : err));

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optDate = z.preprocess((v) => (v === '' || v === 'null' ? null : v), date.nullable().default(null));
const rfqSchema = z.object({
  consignment_id: z.preprocess((v) => (v === '' || v === 'null' || v == null ? null : Number(v)), z.number().int().nullable()),
  forwarder_ids: z.preprocess((v) => (Array.isArray(v) ? v : String(v ?? '').split(',').filter(Boolean)).map(Number),
    z.array(z.number().int()).min(1, 'Select at least one freight forwarder')),
  mode: z.enum(['Sea', 'Air', 'Road']).default('Sea'),
  origin: z.string().trim().min(1, 'Enter the origin'),
  destination: z.string().trim().min(1, 'Enter the destination'),
  cargo_ready_date: optDate,
  quote_due: optDate,
  cargo_details: z.string().trim().default(''),
  packing_list_doc_id: z.preprocess((v) => (v === '' || v == null || v === 'null' ? null : Number(v)), z.number().int().nullable()),
});

async function target(db: Db, poId: number, consignmentId: number | null) {
  const po = await one('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [poId], db);
  if (!po) throw notFound('Purchase order');
  const rule = ruleFor(po.incoterms);
  if (!rule) throw new HttpError(400, 'Set the PO Incoterm first: it decides who arranges freight');
  if (rule.workflow !== 'booking') throw new HttpError(400, `${po.incoterms}: the supplier arranges freight, so no forwarder quotes are needed`);
  let cons: any = null;
  if (po.is_partial) {
    if (!consignmentId) throw new HttpError(400, 'This is a partial shipment: choose the consignment');
    cons = await one('SELECT * FROM po_consignments WHERE id = $1 AND po_id = $2', [consignmentId, poId], db);
    if (!cons) throw notFound('Consignment');
    if (cons.arrived) throw new HttpError(400, `Consignment ${cons.seq} has already arrived`);
  } else {
    if (consignmentId) throw new HttpError(400, 'This PO is a full shipment');
    if (po.ship_status === 'Arrived') throw new HttpError(400, 'This shipment has already arrived');
  }
  if (await one(`SELECT 1 FROM freight_bookings WHERE po_id=$1 AND COALESCE(consignment_id,0)=$2 AND status <> 'Cancelled'`, [poId, cons?.id ?? 0], db)) {
    throw new HttpError(409, 'This shipment already has a booking. Cancel it to ask for new quotes.');
  }
  return { po, cons };
}

rfqRouter.post('/:id/rfqs', lo, withFile, async (req, res) => {
  const id = Number(req.params.id);
  const b = rfqSchema.parse(req.body);
  const ids = [...new Set(b.forwarder_ids)];
  await tx(async (db) => {
    const { po, cons } = await target(db, id, b.consignment_id);
    const ok = await query('SELECT id FROM freight_forwarders WHERE id = ANY($1) AND active', [ids], db);
    if (ok.length !== ids.length) throw new HttpError(400, 'Choose forwarders from the approved registry');
    if (await one(`SELECT 1 FROM freight_rfqs WHERE po_id=$1 AND COALESCE(consignment_id,0)=$2 AND status='Open'`, [id, cons?.id ?? 0], db)) {
      throw new HttpError(409, 'A quote request for this shipment is already open');
    }
    let fileId: number | null = null;
    if (req.file) {
      if (!isAllowedMime(req.file.mimetype)) throw new HttpError(400, 'Attach the packing list as PDF, image, Word or Excel');
      fileId = (await saveFile(req.file, req.user!.id, db)).id;
      // The packing list also counts as the PO's packing list document.
      await db.query(`INSERT INTO documents (po_id, doc_type, file_id) VALUES ($1, 'Packing List', $2)`, [id, fileId]);
    } else if (b.packing_list_doc_id) {
      const d = await one('SELECT file_id FROM documents WHERE id = $1 AND po_id = $2', [b.packing_list_doc_id, id], db);
      if (!d) throw new HttpError(400, 'That document is not on this PO');
      fileId = d.file_id;
    }
    const r = await one(
      `INSERT INTO freight_rfqs (po_id, consignment_id, mode, origin, destination, cargo_ready_date, cargo_details, quote_due, packing_list_file_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [id, cons?.id ?? null, b.mode, b.origin, b.destination, b.cargo_ready_date, b.cargo_details, b.quote_due, fileId, req.user!.id], db);
    for (const f of ids) await db.query('INSERT INTO freight_rfq_recipients (rfq_id, forwarder_id) VALUES ($1,$2)', [r.id, f]);
    await audit(db, req.user!.id, 'create_rfq', 'purchase_order', po.po_number, { forwarders: ids.length, packing_list: !!fileId });
  });
  res.status(201).json(await loadPO(id));
});

async function rfqFull(poId: number, rfqId: number) {
  const r = await one(
    `SELECT r.*, p.po_number, p.vendor, p.incoterms, pc.seq AS consignment_seq,
       (SELECT count(*) FROM po_consignments WHERE po_id = p.id)::int AS cons_total, f.original_name AS packing_name, f.storage_key, f.mime_type
     FROM freight_rfqs r JOIN purchase_orders p ON p.id = r.po_id LEFT JOIN po_consignments pc ON pc.id = r.consignment_id
     LEFT JOIN files f ON f.id = r.packing_list_file_id WHERE r.id = $1 AND r.po_id = $2`, [rfqId, poId]);
  if (!r) throw notFound('Quote request');
  r.recipients = await query(
    `SELECT x.*, f.name, f.contact_name, f.email FROM freight_rfq_recipients x JOIN freight_forwarders f ON f.id = x.forwarder_id
     WHERE x.rfq_id = $1 ORDER BY f.name`, [rfqId]);
  return r;
}

export const d = (v: string | null) => (v ? new Date(v + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'to be advised');

export function rfqEmail(r: any, greeting: string, me: { name: string }) {
  const ship = r.consignment_seq ? ` (consignment ${r.consignment_seq} of ${r.cons_total})` : '';
  const subject = `Request for quotation: ${r.po_number}${ship} · ${r.mode} · ${r.origin} to ${r.destination}`;
  const text = [
    `Dear ${greeting},`,
    '',
    `Please send us your best quotation for ${r.mode.toLowerCase()} freight for the shipment below${r.quote_due ? ` by ${d(r.quote_due)}` : ''}. Include the total cost, currency, transit time and how long the quote is valid.`,
    '',
    `Reference: ${r.po_number}${ship}`,
    `Incoterm: ${r.incoterms}`,
    `Mode: ${r.mode}`,
    `Origin: ${r.origin}`,
    `Destination: ${r.destination}`,
    `Cargo ready date: ${d(r.cargo_ready_date)}`,
    `Cargo details: ${r.cargo_details || '-'}`,
    r.packing_name ? `Packing list: attached (${r.packing_name})` : 'Packing list: to follow',
    '',
    'Kind regards,',
    me.name,
    'Logistics, Fabtech Engineering LLC',
  ].join('\n');
  return { subject, text };
}

rfqRouter.get('/:id/rfqs/:rid/message', lo, async (req, res) => {
  const r = await rfqFull(Number(req.params.id), Number(req.params.rid));
  if (r.status !== 'Open') throw new HttpError(400, 'This quote request is closed');
  const me = (await one('SELECT name, email FROM users WHERE id = $1', [req.user!.id]))!;
  const sample = rfqEmail(r, `${r.recipients[0]?.contact_name || r.recipients[0]?.name} team`, me);
  res.json({
    recipients: r.recipients.map((x: any) => ({ id: x.id, name: x.name, email: x.email })),
    cc: me.email, subject: sample.subject, body: sample.text, attachment: r.packing_name ?? null,
    attachment_file_id: r.packing_list_file_id, can_send: mailEnabled(),
  });
});

const sendSchema = z.object({ method: z.enum(['lmp_email', 'outlook']) });

/** LMP email: one separate email per forwarder (they do not see each other), each with the packing list. Outlook: logged as prepared. */
rfqRouter.post('/:id/rfqs/:rid/send', lo, async (req, res) => {
  const poId = Number(req.params.id);
  const { method } = sendSchema.parse(req.body);
  const r = await rfqFull(poId, Number(req.params.rid));
  if (r.status !== 'Open') throw new HttpError(400, 'This quote request is closed');
  if (method === 'lmp_email' && !mailEnabled()) throw new HttpError(400, 'Email sending is not set up yet. Use "Open in Outlook" for now.');
  const me = (await one('SELECT name, email FROM users WHERE id = $1', [req.user!.id]))!;
  const summary = { sent: [] as string[], failed: [] as string[], no_email: [] as string[] };
  for (const x of r.recipients) {
    if (!x.email) { summary.no_email.push(x.name); continue; }
    const m = rfqEmail(r, `${x.contact_name || x.name} team`, me);
    let status = 'prepared', error = '';
    if (method === 'lmp_email') {
      try {
        await sendMail({
          to: x.email, cc: me.email, replyTo: me.email, subject: m.subject, text: m.text,
          attachments: r.packing_list_file_id ? [{ filename: r.packing_name, path: filePath(r.storage_key), contentType: r.mime_type }] : undefined,
        });
        status = 'sent';
        summary.sent.push(x.name);
      } catch (e) {
        status = 'failed';
        error = (e as Error).message.slice(0, 500);
        summary.failed.push(x.name);
      }
    } else summary.sent.push(x.name);
    await pool.query(
      `INSERT INTO outbound_messages (po_id, rfq_id, kind, method, status, to_addr, cc_addr, subject, body, error, attachments, sent_by)
       VALUES ($1,$2,'rfq',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [poId, r.id, method, status, x.email, me.email, m.subject, m.text, error, method === 'lmp_email' ? (r.packing_name ?? '') : '', req.user!.id],
    );
  }
  res.json({ summary, po: await loadPO(poId) });
});

const quoteSchema = z.object({
  quote_amount: z.number().positive('Enter the quoted amount'),
  quote_currency: z.string().trim().toUpperCase().length(3).default('AED'),
  transit_days: z.number().int().min(0).nullable().default(null),
  valid_until: date.nullable().default(null),
  quote_notes: z.string().trim().default(''),
});

rfqRouter.put('/:id/rfqs/:rid/quotes/:xid', lo, async (req, res) => {
  const poId = Number(req.params.id);
  const b = quoteSchema.parse(req.body);
  const r = await one(`SELECT status FROM freight_rfqs WHERE id=$1 AND po_id=$2`, [Number(req.params.rid), poId]);
  if (!r) throw notFound('Quote request');
  if (r.status !== 'Open') throw new HttpError(400, 'This quote request is closed');
  const x = await one(
    `UPDATE freight_rfq_recipients SET quote_amount=$1, quote_currency=$2, transit_days=$3, valid_until=$4, quote_notes=$5, quoted_at=now()
     WHERE id=$6 AND rfq_id=$7 RETURNING id`, [b.quote_amount, b.quote_currency, b.transit_days, b.valid_until, b.quote_notes, Number(req.params.xid), Number(req.params.rid)]);
  if (!x) throw notFound('Forwarder on this request');
  await audit(pool, req.user!.id, 'record_quote', 'purchase_order', poId, { rfq: Number(req.params.rid), ...b });
  res.json(await loadPO(poId));
});

/** Award: closes the RFQ and opens a booking request with the chosen forwarder, carrying the cargo details over. */
rfqRouter.post('/:id/rfqs/:rid/award', lo, async (req, res) => {
  const poId = Number(req.params.id);
  const { recipient_id } = z.object({ recipient_id: z.number().int() }).parse(req.body);
  await tx(async (db) => {
    const r = await one('SELECT * FROM freight_rfqs WHERE id=$1 AND po_id=$2 FOR UPDATE', [Number(req.params.rid), poId], db);
    if (!r) throw notFound('Quote request');
    if (r.status !== 'Open') throw new HttpError(400, 'This quote request is closed');
    const x = await one('SELECT * FROM freight_rfq_recipients WHERE id=$1 AND rfq_id=$2', [recipient_id, r.id], db);
    if (!x) throw notFound('Forwarder on this request');
    if (x.quote_amount === null) throw new HttpError(400, 'Record this forwarder\'s quote before awarding');
    const details = [r.cargo_details, `Quoted ${x.quote_currency} ${Number(x.quote_amount).toLocaleString('en-AE')}${x.transit_days !== null ? `, ${x.transit_days} days transit` : ''}`]
      .filter(Boolean).join('. ');
    const bk = await one(
      `INSERT INTO freight_bookings (po_id, consignment_id, forwarder_id, mode, origin, destination, cargo_ready_date, cargo_details, requested_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [poId, r.consignment_id, x.forwarder_id, r.mode, r.origin, r.destination, r.cargo_ready_date, details, req.user!.id], db);
    await db.query(`UPDATE freight_rfqs SET status='Awarded', booking_id=$1 WHERE id=$2`, [bk.id, r.id]);
    await db.query('UPDATE freight_rfq_recipients SET awarded = (id = $1) WHERE rfq_id = $2', [x.id, r.id]);
    await audit(db, req.user!.id, 'award_rfq', 'purchase_order', poId, { rfq: r.id, forwarder: x.forwarder_id, amount: x.quote_amount });
  });
  res.json(await loadPO(poId));
});

rfqRouter.post('/:id/rfqs/:rid/cancel', lo, async (req, res) => {
  const poId = Number(req.params.id);
  const r = await one(`UPDATE freight_rfqs SET status='Cancelled' WHERE id=$1 AND po_id=$2 AND status='Open' RETURNING id`, [Number(req.params.rid), poId]);
  if (!r) throw new HttpError(400, 'This quote request is not open');
  await audit(pool, req.user!.id, 'cancel_rfq', 'purchase_order', poId, { rfq: r.id });
  res.json(await loadPO(poId));
});
