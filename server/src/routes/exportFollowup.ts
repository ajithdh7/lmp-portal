import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, pool, query, tx, type Db } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { exportRuleFor, type ExportWorkflow } from '../exportFollowup.js';
import { mailEnabled, sendMail } from '../mailer.js';
import { filePath, isAllowedMime, saveFile } from '../storage.js';
import { appUrl } from './outbound.js';
import { d, rfqEmail, RFQ_ATTACH_MB } from './rfq.js';
import { loadSO } from './sos.js';

/** Export follow-up for SOs (seller's view): details, forwarder quotes and bookings, customer links, messages. Mounted under /api/sos. */
export const exportFollowupRouter = Router();
const lo = requirePermission('shipment:update');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optDate = z.preprocess((v) => (v === '' || v === 'null' || v === undefined ? null : v), date.nullable());

// ---------- SO details and shipment ----------
exportFollowupRouter.patch('/:id/details', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = z.object({ incoterms: z.string().trim().toUpperCase().max(10).optional(), logistics_officer_id: z.number().int().nullable().optional() }).parse(req.body);
  const so = await one('SELECT * FROM sales_orders WHERE id=$1', [id]);
  if (!so) throw notFound('Sales order');
  await pool.query('UPDATE sales_orders SET incoterms=$1, logistics_officer_id=$2, updated_at=now() WHERE id=$3',
    [b.incoterms ?? so.incoterms, b.logistics_officer_id !== undefined ? b.logistics_officer_id : so.logistics_officer_id, id]);
  await audit(pool, req.user!.id, 'update_so_details', 'sales_order', so.so_number, b);
  res.json(await loadSO(id));
});

const shipPatch = z.object({
  bl_awb: z.string().trim().optional(), vessel: z.string().trim().optional(), booking_ref: z.string().trim().optional(), forwarder_name: z.string().trim().optional(),
  cutoff_date: date.nullable().optional(), etd: date.nullable().optional(), eta: date.nullable().optional(), insurance_ref: z.string().trim().optional(), shipped: z.boolean().optional(),
});
exportFollowupRouter.patch('/:id/shipment', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = shipPatch.parse(req.body);
  await tx(async (db) => {
    const so = await one('SELECT * FROM sales_orders WHERE id=$1 FOR UPDATE', [id], db);
    if (!so) throw notFound('Sales order');
    const v = (k: keyof typeof b) => (b[k] !== undefined ? b[k] : so[k]);
    await db.query(
      `UPDATE sales_orders SET bl_awb=$1, vessel=$2, booking_ref=$3, forwarder_name=$4, cutoff_date=$5, etd=$6, eta=$7, insurance_ref=$8, shipped=$9,
         shipped_at = CASE WHEN $9 AND NOT shipped THEN now() WHEN NOT $9 THEN NULL ELSE shipped_at END, updated_at=now() WHERE id=$10`,
      [v('bl_awb'), v('vessel'), v('booking_ref'), v('forwarder_name'), v('cutoff_date'), v('etd'), v('eta'), v('insurance_ref'), v('shipped'), id]);
    await audit(db, req.user!.id, 'update_so_shipment', 'sales_order', so.so_number, b);
  });
  res.json(await loadSO(id));
});

/** The SO and the shipment (whole SO or one consignment), checked against the Incoterm workflow. */
async function shipment(db: Db, soId: number, consId: number | null | undefined, workflow: ExportWorkflow) {
  const so = await one('SELECT * FROM sales_orders WHERE id = $1 FOR UPDATE', [soId], db);
  if (!so) throw notFound('Sales order');
  const rule = exportRuleFor(so.incoterms);
  if (!rule) throw new HttpError(400, 'Set the SO Incoterm first: it decides who arranges freight');
  if (rule.workflow !== workflow) {
    throw new HttpError(400, workflow === 'booking'
      ? `${so.incoterms}: the buyer arranges main freight, so ask the customer for their forwarder's booking instead`
      : `${so.incoterms}: Fabtech arranges freight, so book a freight forwarder instead`);
  }
  const hasCons = (await one('SELECT count(*)::int AS n FROM so_consignments WHERE so_id=$1', [soId], db))!.n > 0;
  let cons: any = null;
  if (so.is_partial && hasCons) {
    if (!consId) throw new HttpError(400, 'This is a partial dispatch: choose the consignment');
    cons = await one('SELECT * FROM so_consignments WHERE id=$1 AND so_id=$2', [consId, soId], db);
    if (!cons) throw notFound('Consignment');
    if (cons.shipped) throw new HttpError(400, `Consignment ${cons.seq} has already shipped`);
  } else {
    if (consId) throw new HttpError(400, 'This SO ships in full');
    if (so.shipped) throw new HttpError(400, 'This SO has already shipped');
  }
  return { so, cons, target: cons ? `consignment ${cons.seq}` : 'whole SO' };
}

async function applyShipment(db: Db, so: any, cons: any, x: Record<string, unknown>) {
  const keep = (k: string, cur: any) => (x[k] === undefined || x[k] === '' || x[k] === null ? cur[k] : x[k]);
  const row = cons ?? so;
  await db.query(`UPDATE ${cons ? 'so_consignments' : 'sales_orders'} SET bl_awb=$1, vessel=$2, booking_ref=$3, forwarder_name=$4, cutoff_date=$5, etd=$6, eta=$7 WHERE id=$8`,
    ['bl_awb', 'vessel', 'booking_ref', 'forwarder_name', 'cutoff_date', 'etd', 'eta'].map((k) => keep(k, row)).concat(row.id));
  await db.query('UPDATE sales_orders SET updated_at=now() WHERE id=$1', [so.id]);
}

// ---------- Forwarder booking (CFR/CPT/CIF/CIP/DAP/DPU/DDP) ----------
const bookingSchema = z.object({
  consignment_id: z.number().int().nullable().optional(), forwarder_id: z.number().int(), mode: z.enum(['Sea', 'Air', 'Road']).default('Sea'),
  origin: z.string().trim().min(1, 'Enter the origin'), destination: z.string().trim().min(1, 'Enter the destination'),
  cargo_ready_date: date.nullable().default(null), cargo_details: z.string().trim().default(''),
});
exportFollowupRouter.post('/:id/bookings', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = bookingSchema.parse(req.body);
  await tx(async (db) => {
    const { so, cons, target } = await shipment(db, id, b.consignment_id, 'booking');
    if (!(await one('SELECT 1 FROM freight_forwarders WHERE id=$1 AND active', [b.forwarder_id], db))) throw new HttpError(400, 'Choose a forwarder from the approved registry');
    if (await one(`SELECT 1 FROM freight_bookings WHERE so_id=$1 AND COALESCE(so_consignment_id,0)=$2 AND status <> 'Cancelled'`, [id, cons?.id ?? 0], db)) {
      throw new HttpError(409, `There is already a booking for the ${target}. Cancel it to book again.`);
    }
    await db.query(`INSERT INTO freight_bookings (so_id, so_consignment_id, forwarder_id, mode, origin, destination, cargo_ready_date, cargo_details, requested_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, cons?.id ?? null, b.forwarder_id, b.mode, b.origin, b.destination, b.cargo_ready_date, b.cargo_details, req.user!.id]);
    await audit(db, req.user!.id, 'request_booking', 'sales_order', so.so_number, { target, ...b });
  });
  res.status(201).json(await loadSO(id));
});

exportFollowupRouter.post('/:id/bookings/:bid/confirm', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = z.object({
    booking_ref: z.string().trim().min(1, 'Enter the booking reference'), vessel: z.string().trim().min(1, 'Enter the vessel or flight'),
    cutoff_date: optDate.default(null), etd: date, eta: date, insurance_ref: z.string().trim().default(''),
  }).refine((x) => x.eta >= x.etd, { message: 'ETA must be on or after ETD', path: ['eta'] }).parse(req.body);
  await tx(async (db) => {
    const bk = await one('SELECT b.*, f.name AS forwarder_name FROM freight_bookings b JOIN freight_forwarders f ON f.id = b.forwarder_id WHERE b.id=$1 AND b.so_id=$2 FOR UPDATE OF b', [Number(req.params.bid), id], db);
    if (!bk) throw notFound('Booking');
    if (bk.status === 'Cancelled') throw new HttpError(400, 'This booking was cancelled');
    const so = await one('SELECT * FROM sales_orders WHERE id=$1', [id], db);
    if (exportRuleFor(so.incoterms)?.insurance_required && !b.insurance_ref && !so.insurance_ref) {
      throw new HttpError(400, `${so.incoterms}: Fabtech insures the cargo. Enter the insurance policy or certificate number.`);
    }
    await db.query(`UPDATE freight_bookings SET status='Confirmed', booking_ref=$1, vessel=$2, etd=$3, eta=$4, insurance_ref=$5, confirmed_by=$6, confirmed_at=now() WHERE id=$7`,
      [b.booking_ref, b.vessel, b.etd, b.eta, b.insurance_ref, req.user!.id, bk.id]);
    if (b.insurance_ref) await db.query('UPDATE sales_orders SET insurance_ref=$1 WHERE id=$2', [b.insurance_ref, id]);
    const cons = bk.so_consignment_id ? await one('SELECT * FROM so_consignments WHERE id=$1', [bk.so_consignment_id], db) : null;
    await applyShipment(db, so, cons, { booking_ref: b.booking_ref, vessel: b.vessel, etd: b.etd, eta: b.eta, cutoff_date: b.cutoff_date, forwarder_name: bk.forwarder_name });
    await audit(db, req.user!.id, 'confirm_booking', 'sales_order', so.so_number, b);
  });
  res.json(await loadSO(id));
});

exportFollowupRouter.post('/:id/bookings/:bid/cancel', lo, async (req, res) => {
  const id = Number(req.params.id);
  const bk = await one(`UPDATE freight_bookings SET status='Cancelled' WHERE id=$1 AND so_id=$2 AND status <> 'Cancelled' RETURNING id`, [Number(req.params.bid), id]);
  if (!bk) throw notFound('Booking');
  await audit(pool, req.user!.id, 'cancel_booking', 'sales_order', id, { booking: bk.id });
  res.json(await loadSO(id));
});

// ---------- Forwarder quotes (RFQ) ----------
const packingUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: RFQ_ATTACH_MB * 1024 * 1024, files: 1 } });
const withFile = (req: Request, res: Response, next: NextFunction) =>
  packingUpload.single('packing_list')(req, res, (err: any) => next(err?.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, `The packing list must be ${RFQ_ATTACH_MB} MB or smaller`) : err));
const rfqSchema = z.object({
  consignment_id: z.preprocess((v) => (v === '' || v === 'null' || v == null ? null : Number(v)), z.number().int().nullable()),
  forwarder_ids: z.preprocess((v) => (Array.isArray(v) ? v : String(v ?? '').split(',').filter(Boolean)).map(Number), z.array(z.number().int()).min(1, 'Select at least one freight forwarder')),
  mode: z.enum(['Sea', 'Air', 'Road']).default('Sea'), origin: z.string().trim().min(1, 'Enter the origin'), destination: z.string().trim().min(1, 'Enter the destination'),
  cargo_ready_date: optDate.default(null), quote_due: optDate.default(null), cargo_details: z.string().trim().default(''),
  packing_list_doc_id: z.preprocess((v) => (v === '' || v == null || v === 'null' ? null : Number(v)), z.number().int().nullable()),
});

exportFollowupRouter.post('/:id/rfqs', lo, withFile, async (req, res) => {
  const id = Number(req.params.id);
  const b = rfqSchema.parse(req.body);
  const ids = [...new Set(b.forwarder_ids)];
  await tx(async (db) => {
    const { so, cons } = await shipment(db, id, b.consignment_id, 'booking');
    if (await one(`SELECT 1 FROM freight_bookings WHERE so_id=$1 AND COALESCE(so_consignment_id,0)=$2 AND status <> 'Cancelled'`, [id, cons?.id ?? 0], db)) {
      throw new HttpError(409, 'This shipment already has a booking. Cancel it to ask for new quotes.');
    }
    if ((await query('SELECT id FROM freight_forwarders WHERE id = ANY($1) AND active', [ids], db)).length !== ids.length) throw new HttpError(400, 'Choose forwarders from the approved registry');
    if (await one(`SELECT 1 FROM freight_rfqs WHERE so_id=$1 AND COALESCE(so_consignment_id,0)=$2 AND status='Open'`, [id, cons?.id ?? 0], db)) {
      throw new HttpError(409, 'A quote request for this shipment is already open');
    }
    let fileId: number | null = null;
    if (req.file) {
      if (!isAllowedMime(req.file.mimetype)) throw new HttpError(400, 'Attach the packing list as PDF, image, Word or Excel');
      fileId = (await saveFile(req.file, req.user!.id, db)).id;
      await db.query(`INSERT INTO documents (so_id, doc_type, file_id) VALUES ($1, 'Packing List', $2)`, [id, fileId]);
    } else if (b.packing_list_doc_id) {
      const doc = await one('SELECT file_id FROM documents WHERE id = $1 AND so_id = $2', [b.packing_list_doc_id, id], db);
      if (!doc) throw new HttpError(400, 'That document is not on this SO');
      fileId = doc.file_id;
    }
    const r = await one(`INSERT INTO freight_rfqs (so_id, so_consignment_id, mode, origin, destination, cargo_ready_date, cargo_details, quote_due, packing_list_file_id, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [id, cons?.id ?? null, b.mode, b.origin, b.destination, b.cargo_ready_date, b.cargo_details, b.quote_due, fileId, req.user!.id], db);
    for (const f of ids) await db.query('INSERT INTO freight_rfq_recipients (rfq_id, forwarder_id) VALUES ($1,$2)', [r!.id, f]);
    await audit(db, req.user!.id, 'create_rfq', 'sales_order', so.so_number, { forwarders: ids.length, packing_list: !!fileId });
  });
  res.status(201).json(await loadSO(id));
});

async function rfqFull(soId: number, rfqId: number) {
  const r = await one(`SELECT r.*, s.so_number AS po_number, s.customer, s.incoterms, sc.seq AS consignment_seq,
       (SELECT count(*) FROM so_consignments WHERE so_id = s.id)::int AS cons_total, f.original_name AS packing_name, f.storage_key, f.mime_type
     FROM freight_rfqs r JOIN sales_orders s ON s.id = r.so_id LEFT JOIN so_consignments sc ON sc.id = r.so_consignment_id
     LEFT JOIN files f ON f.id = r.packing_list_file_id WHERE r.id = $1 AND r.so_id = $2`, [rfqId, soId]);
  if (!r) throw notFound('Quote request');
  r.recipients = await query(`SELECT x.*, f.name, f.contact_name, f.email FROM freight_rfq_recipients x JOIN freight_forwarders f ON f.id = x.forwarder_id
     WHERE x.rfq_id = $1 ORDER BY f.name`, [rfqId]);
  return r;
}
const me = async (id: number) => (await one('SELECT name, email FROM users WHERE id = $1', [id]))!;

exportFollowupRouter.get('/:id/rfqs/:rid/message', lo, async (req, res) => {
  const r = await rfqFull(Number(req.params.id), Number(req.params.rid));
  if (r.status !== 'Open') throw new HttpError(400, 'This quote request is closed');
  const u = await me(req.user!.id);
  const s = rfqEmail(r, `${r.recipients[0]?.contact_name || r.recipients[0]?.name} team`, u);
  res.json({ recipients: r.recipients.map((x: any) => ({ id: x.id, name: x.name, email: x.email })), cc: u.email, subject: s.subject, body: s.text,
    attachment: r.packing_name ?? null, attachment_file_id: r.packing_list_file_id, can_send: mailEnabled() });
});

exportFollowupRouter.post('/:id/rfqs/:rid/send', lo, async (req, res) => {
  const soId = Number(req.params.id);
  const { method } = z.object({ method: z.enum(['lmp_email', 'outlook']) }).parse(req.body);
  const r = await rfqFull(soId, Number(req.params.rid));
  if (r.status !== 'Open') throw new HttpError(400, 'This quote request is closed');
  if (method === 'lmp_email' && !mailEnabled()) throw new HttpError(400, 'Email sending is not set up yet. Use "Open in Outlook" for now.');
  const u = await me(req.user!.id);
  const summary = { sent: [] as string[], failed: [] as string[], no_email: [] as string[] };
  for (const x of r.recipients) {
    if (!x.email) { summary.no_email.push(x.name); continue; }
    const m = rfqEmail(r, `${x.contact_name || x.name} team`, u);
    let status = 'prepared', error = '';
    if (method === 'lmp_email') {
      try {
        await sendMail({ to: x.email, cc: u.email, replyTo: u.email, subject: m.subject, text: m.text,
          attachments: r.packing_list_file_id ? [{ filename: r.packing_name, path: filePath(r.storage_key), contentType: r.mime_type }] : undefined });
        status = 'sent'; summary.sent.push(x.name);
      } catch (e) { status = 'failed'; error = (e as Error).message.slice(0, 500); summary.failed.push(x.name); }
    } else summary.sent.push(x.name);
    await pool.query(`INSERT INTO outbound_messages (so_id, rfq_id, kind, method, status, to_addr, cc_addr, subject, body, error, attachments, sent_by)
      VALUES ($1,$2,'rfq',$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [soId, r.id, method, status, x.email, u.email, m.subject, m.text, error, method === 'lmp_email' ? (r.packing_name ?? '') : '', req.user!.id]);
  }
  res.json({ summary, po: await loadSO(soId) });
});

exportFollowupRouter.put('/:id/rfqs/:rid/quotes/:xid', lo, async (req, res) => {
  const soId = Number(req.params.id);
  const b = z.object({
    quote_amount: z.number().positive('Enter the quoted amount'), quote_currency: z.string().trim().toUpperCase().length(3).default('AED'),
    transit_days: z.number().int().min(0).nullable().default(null), valid_until: date.nullable().default(null), quote_notes: z.string().trim().default(''),
  }).parse(req.body);
  const r = await one('SELECT status FROM freight_rfqs WHERE id=$1 AND so_id=$2', [Number(req.params.rid), soId]);
  if (!r) throw notFound('Quote request');
  if (r.status !== 'Open') throw new HttpError(400, 'This quote request is closed');
  const x = await one(`UPDATE freight_rfq_recipients SET quote_amount=$1, quote_currency=$2, transit_days=$3, valid_until=$4, quote_notes=$5, quoted_at=now()
     WHERE id=$6 AND rfq_id=$7 RETURNING id`, [b.quote_amount, b.quote_currency, b.transit_days, b.valid_until, b.quote_notes, Number(req.params.xid), Number(req.params.rid)]);
  if (!x) throw notFound('Forwarder on this request');
  await audit(pool, req.user!.id, 'record_quote', 'sales_order', soId, { rfq: Number(req.params.rid), ...b });
  res.json(await loadSO(soId));
});

exportFollowupRouter.post('/:id/rfqs/:rid/award', lo, async (req, res) => {
  const soId = Number(req.params.id);
  const { recipient_id } = z.object({ recipient_id: z.number().int() }).parse(req.body);
  await tx(async (db) => {
    const r = await one('SELECT * FROM freight_rfqs WHERE id=$1 AND so_id=$2 FOR UPDATE', [Number(req.params.rid), soId], db);
    if (!r) throw notFound('Quote request');
    if (r.status !== 'Open') throw new HttpError(400, 'This quote request is closed');
    const x = await one('SELECT * FROM freight_rfq_recipients WHERE id=$1 AND rfq_id=$2', [recipient_id, r.id], db);
    if (!x) throw notFound('Forwarder on this request');
    if (x.quote_amount === null) throw new HttpError(400, "Record this forwarder's quote before awarding");
    const details = [r.cargo_details, `Quoted ${x.quote_currency} ${Number(x.quote_amount).toLocaleString('en-AE')}${x.transit_days !== null ? `, ${x.transit_days} days transit` : ''}`].filter(Boolean).join('. ');
    const bk = await one(`INSERT INTO freight_bookings (so_id, so_consignment_id, forwarder_id, mode, origin, destination, cargo_ready_date, cargo_details, requested_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [soId, r.so_consignment_id, x.forwarder_id, r.mode, r.origin, r.destination, r.cargo_ready_date, details, req.user!.id], db);
    await db.query(`UPDATE freight_rfqs SET status='Awarded', booking_id=$1 WHERE id=$2`, [bk!.id, r.id]);
    await db.query('UPDATE freight_rfq_recipients SET awarded = (id = $1) WHERE rfq_id = $2', [x.id, r.id]);
    await audit(db, req.user!.id, 'award_rfq', 'sales_order', soId, { rfq: r.id, forwarder: x.forwarder_id, amount: x.quote_amount });
  });
  res.json(await loadSO(soId));
});

exportFollowupRouter.post('/:id/rfqs/:rid/cancel', lo, async (req, res) => {
  const soId = Number(req.params.id);
  const r = await one(`UPDATE freight_rfqs SET status='Cancelled' WHERE id=$1 AND so_id=$2 AND status='Open' RETURNING id`, [Number(req.params.rid), soId]);
  if (!r) throw new HttpError(400, 'This quote request is not open');
  await audit(pool, req.user!.id, 'cancel_rfq', 'sales_order', soId, { rfq: r.id });
  res.json(await loadSO(soId));
});

// ---------- Customer link (EXW / FCA / FAS / FOB) ----------
exportFollowupRouter.post('/:id/customer-links', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = z.object({
    consignment_id: z.number().int().nullable().optional(),
    customer_email: z.union([z.literal(''), z.string().trim().toLowerCase().email()]).default(''),
    days_valid: z.number().int().min(1).max(90).default(14),
  }).parse(req.body ?? {});
  const token = crypto.randomBytes(24).toString('base64url');
  await tx(async (db) => {
    const { so, cons, target } = await shipment(db, id, b.consignment_id, 'customer');
    if (await one(`SELECT 1 FROM customer_links WHERE so_id=$1 AND COALESCE(so_consignment_id,0)=$2 AND status IN ('Awaiting Customer','Submitted','Correction Requested')`, [id, cons?.id ?? 0], db)) {
      throw new HttpError(409, `A customer link for the ${target} is already open. Revoke it to send a new one.`);
    }
    await db.query(`INSERT INTO customer_links (so_id, so_consignment_id, token, customer_email, expires_at, created_by) VALUES ($1,$2,$3,$4, now() + make_interval(days => $5), $6)`,
      [id, cons?.id ?? null, token, b.customer_email, b.days_valid, req.user!.id]);
    await audit(db, req.user!.id, 'create_customer_link', 'sales_order', so.so_number, { target, customer_email: b.customer_email });
  });
  res.status(201).json(await loadSO(id));
});

exportFollowupRouter.post('/:id/customer-links/:lid/review', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = z.discriminatedUnion('action', [
    z.object({ action: z.literal('confirm'), note: z.string().trim().default('') }),
    z.object({ action: z.literal('correction'), note: z.string().trim().min(1, 'Tell the customer what to correct') }),
  ]).parse(req.body);
  await tx(async (db) => {
    const l = await one('SELECT * FROM customer_links WHERE id=$1 AND so_id=$2 FOR UPDATE', [Number(req.params.lid), id], db);
    if (!l) throw notFound('Customer link');
    if (l.status !== 'Submitted') throw new HttpError(400, 'There is no customer submission to review');
    await db.query('UPDATE customer_links SET status=$1, review_note=$2, reviewed_by=$3, reviewed_at=now() WHERE id=$4',
      [b.action === 'confirm' ? 'Confirmed' : 'Correction Requested', b.note, req.user!.id, l.id]);
    const so = await one('SELECT * FROM sales_orders WHERE id=$1', [id], db);
    if (b.action === 'confirm') {
      const cons = l.so_consignment_id ? await one('SELECT * FROM so_consignments WHERE id=$1', [l.so_consignment_id], db) : null;
      await applyShipment(db, so, cons, { booking_ref: l.booking_ref, vessel: l.vessel, forwarder_name: l.forwarder_name, cutoff_date: l.cutoff_date ?? l.collection_date, etd: l.etd, eta: l.eta });
      await db.query(`INSERT INTO documents (so_id, doc_type, file_id) SELECT $1, c.doc_type, c.file_id FROM customer_link_files c WHERE c.link_id = $2
        AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.file_id = c.file_id)`, [id, l.id]);
    }
    await audit(db, req.user!.id, b.action === 'confirm' ? 'confirm_customer_booking' : 'request_customer_correction', 'sales_order', so.so_number, { note: b.note });
  });
  res.json(await loadSO(id));
});

exportFollowupRouter.post('/:id/customer-links/:lid/revoke', lo, async (req, res) => {
  const id = Number(req.params.id);
  const l = await one(`UPDATE customer_links SET status='Revoked' WHERE id=$1 AND so_id=$2 AND status IN ('Awaiting Customer','Submitted','Correction Requested') RETURNING id`, [Number(req.params.lid), id]);
  if (!l) throw new HttpError(400, 'This link is not open');
  await audit(pool, req.user!.id, 'revoke_customer_link', 'sales_order', id, { link: l.id });
  res.json(await loadSO(id));
});

// ---------- Messages: booking request to a forwarder, link to the customer ----------
async function bookingMessage(soId: number, bookingId: number, userId: number) {
  const b = await one(`SELECT b.*, f.name AS ff_name, f.contact_name, f.email AS ff_email, s.so_number, s.customer, s.incoterms, s.destination AS so_dest,
      sc.seq AS consignment_seq, (SELECT count(*) FROM so_consignments WHERE so_id = s.id)::int AS cons_total
    FROM freight_bookings b JOIN freight_forwarders f ON f.id = b.forwarder_id JOIN sales_orders s ON s.id = b.so_id
    LEFT JOIN so_consignments sc ON sc.id = b.so_consignment_id WHERE b.id = $1 AND b.so_id = $2`, [bookingId, soId]);
  if (!b) throw notFound('Booking');
  if (b.status !== 'Requested') throw new HttpError(400, 'Only an open booking request can be sent');
  const u = await me(userId);
  const rule = exportRuleFor(b.incoterms);
  const ship = b.consignment_seq ? ` (consignment ${b.consignment_seq} of ${b.cons_total})` : '';
  const subject = `Export booking request: ${b.so_number}${ship} · ${b.mode} · ${b.origin} to ${b.destination}`;
  const text = [`Dear ${b.contact_name || b.ff_name} team,`, '',
    `Please book ${b.mode.toLowerCase()} freight for our export below and confirm the booking reference, ${b.mode === 'Air' ? 'flight' : 'vessel'}, cargo cut-off, ETD and ETA.`, '',
    `Our reference: ${b.so_number}${ship}`, `Consignee: ${b.customer}`, `Incoterm: ${b.incoterms}`, `Mode: ${b.mode}`, `Origin: ${b.origin}`, `Destination: ${b.destination}`,
    `Cargo ready date: ${d(b.cargo_ready_date)}`, `Cargo details: ${b.cargo_details || '-'}`,
    ...(rule?.insurance_required ? ['Cargo insurance: please quote / arrange cover as required under ' + b.incoterms + '.'] : []),
    ...(rule?.seller_import_clearance ? ['Destination: we also need customs clearance and duty payment at destination (DDP). Please include it.'] : []),
    '', 'Kind regards,', u.name, 'Logistics, Fabtech Engineering LLC'].join('\n');
  return { kind: 'booking_request', booking_id: b.id, link_id: null, to: b.ff_email as string, cc: u.email as string, subject, text,
    missing: b.ff_email ? '' : `${b.ff_name} has no email in the forwarder registry` };
}

async function customerMessage(req: Request, soId: number, linkId: number, userId: number) {
  const l = await one(`SELECT l.*, s.so_number, s.customer, s.incoterms, sc.seq AS consignment_seq, (SELECT count(*) FROM so_consignments WHERE so_id = s.id)::int AS cons_total
    FROM customer_links l JOIN sales_orders s ON s.id = l.so_id LEFT JOIN so_consignments sc ON sc.id = l.so_consignment_id WHERE l.id = $1 AND l.so_id = $2`, [linkId, soId]);
  if (!l) throw notFound('Customer link');
  if (!['Awaiting Customer', 'Correction Requested'].includes(l.status)) throw new HttpError(400, 'Only an open customer link can be sent');
  const u = await me(userId);
  const ship = l.consignment_seq ? ` (consignment ${l.consignment_seq} of ${l.cons_total})` : '';
  const exw = String(l.incoterms).toUpperCase().startsWith('EXW');
  const url = `${appUrl(req)}/customer/${l.token}`;
  const subject = l.status === 'Correction Requested' ? `Correction needed: ${exw ? 'collection' : 'booking'} details for ${l.so_number}${ship}`
    : `${exw ? 'Collection' : 'Booking'} details requested: ${l.so_number}${ship}`;
  const text = [`Dear ${l.customer} team,`, '',
    l.status === 'Correction Requested' ? `Please correct the details for our ${l.so_number}${ship}: ${l.review_note}`
      : exw ? `Your order ${l.so_number}${ship} is sold EXW. Please tell us when and how you will collect: collection date, your forwarder or transporter, and their contact.`
        : `Your order ${l.so_number}${ship} is sold ${l.incoterms}, so your forwarder books the main freight. Please send us their booking: forwarder, booking reference, vessel/flight, cargo cut-off, ETD and ETA.`,
    '', `Submit here (no login needed): ${url}`, `The link is valid until ${new Date(l.expires_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}.`,
    '', 'Kind regards,', u.name, 'Logistics, Fabtech Engineering LLC'].join('\n');
  return { kind: 'customer_link', booking_id: null, link_id: l.id, to: l.customer_email as string, cc: u.email as string, subject, text, missing: l.customer_email ? '' : 'No customer email on this link' };
}

for (const kind of ['bookings', 'customer-links']) {
  const build = (req: Request) => (kind === 'bookings' ? bookingMessage(Number(req.params.id), Number(req.params.ref), req.user!.id) : customerMessage(req, Number(req.params.id), Number(req.params.ref), req.user!.id));
  exportFollowupRouter.get(`/:id/${kind}/:ref/message`, lo, async (req, res) => {
    const m = await build(req);
    res.json({ to: m.to, cc: m.cc, subject: m.subject, body: m.text, missing: m.missing, can_send: mailEnabled() });
  });
  exportFollowupRouter.post(`/:id/${kind}/:ref/message`, lo, async (req, res) => {
    const soId = Number(req.params.id);
    const b = z.object({ method: z.enum(['lmp_email', 'outlook']), to: z.union([z.literal(''), z.string().trim().email('Enter a valid recipient email')]).optional() }).parse(req.body);
    const m = await build(req);
    const to = b.to || m.to;
    if (b.method === 'lmp_email' && !to) throw new HttpError(400, m.missing || 'Enter the recipient email');
    if (b.method === 'lmp_email' && !mailEnabled()) throw new HttpError(400, 'Email sending is not set up yet. Use "Open in Outlook" for now.');
    let status = 'prepared', error = '';
    if (b.method === 'lmp_email') {
      try { await sendMail({ to, cc: m.cc, replyTo: m.cc, subject: m.subject, text: m.text }); status = 'sent'; } catch (e) { status = 'failed'; error = (e as Error).message.slice(0, 500); }
    }
    await pool.query(`INSERT INTO outbound_messages (so_id, booking_id, customer_link_id, kind, method, status, to_addr, cc_addr, subject, body, error, sent_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [soId, m.booking_id, m.link_id, m.kind, b.method, status, to, m.cc, m.subject, m.text, error, req.user!.id]);
    if (status === 'failed') throw new HttpError(502, `The email could not be sent: ${error}. Nothing was delivered; try again or use Outlook.`);
    res.json(await loadSO(soId));
  });
}
