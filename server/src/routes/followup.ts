import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, pool, tx, type Db } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { ruleFor, type Workflow } from '../followup.js';
import { loadPO } from './pos.js';

/** FR-IMP-004 (supplier notification) and FR-IMP-005 (freight forwarder booking), mounted under /api/pos. */
export const followupRouter = Router();
const lo = requirePermission('shipment:update');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Loads the PO and the shipment (whole PO or one consignment) a booking or notice is for, and checks the Incoterm workflow. */
async function shipment(db: Db, poId: number, consignmentId: number | null | undefined, workflow: Workflow) {
  const po = await one('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [poId], db);
  if (!po) throw notFound('Purchase order');
  const rule = ruleFor(po.incoterms);
  if (!rule) throw new HttpError(400, 'Set the PO Incoterm first: it decides who arranges freight');
  if (rule.workflow !== workflow) {
    throw new HttpError(400, workflow === 'booking'
      ? `${po.incoterms}: the supplier arranges freight, so use a supplier notification instead of a booking`
      : `${po.incoterms}: the company arranges freight, so book a freight forwarder instead`);
  }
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
  return { po, cons, target: cons ? `consignment ${cons.seq}` : 'whole PO' };
}

/** Writes confirmed shipment details onto the PO (full shipment) or the consignment. */
async function applyShipment(db: Db, po: any, cons: any, d: { bl_awb?: string; vessel?: string; etd?: string | null; eta?: string | null; ship_date?: string | null }) {
  const keep = (v: unknown, cur: unknown) => (v === undefined || v === '' || v === null ? cur : v);
  if (cons) {
    await db.query('UPDATE po_consignments SET bl_awb=$1, vessel=$2, etd=$3, eta=$4, ship_date=$5 WHERE id=$6', [
      keep(d.bl_awb, cons.bl_awb), keep(d.vessel, cons.vessel), keep(d.etd, cons.etd), keep(d.eta, cons.eta), keep(d.ship_date, cons.ship_date), cons.id,
    ]);
  } else {
    await db.query(
      `UPDATE purchase_orders SET bl_awb=$1, vessel=$2, etd=$3, eta=$4, ship_date=$5,
         ship_status = CASE WHEN ship_status = 'Pending' AND $6 THEN 'In Transit' ELSE ship_status END, updated_at=now() WHERE id=$7`,
      [keep(d.bl_awb, po.bl_awb), keep(d.vessel, po.vessel), keep(d.etd, po.etd), keep(d.eta, po.eta), keep(d.ship_date, po.ship_date), !!d.ship_date, po.id],
    );
  }
  if (cons) await db.query('UPDATE purchase_orders SET updated_at=now() WHERE id=$1', [po.id]);
}

// ---------- FR-IMP-005: freight forwarder booking ----------
const bookingSchema = z.object({
  consignment_id: z.number().int().nullable().optional(),
  forwarder_id: z.number().int(),
  mode: z.enum(['Sea', 'Air', 'Road']).default('Sea'),
  origin: z.string().trim().min(1, 'Enter the origin'),
  destination: z.string().trim().min(1, 'Enter the destination'),
  cargo_ready_date: date.nullable().default(null),
  cargo_details: z.string().trim().default(''),
});

followupRouter.post('/:id/bookings', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = bookingSchema.parse(req.body);
  await tx(async (db) => {
    const { po, cons, target } = await shipment(db, id, b.consignment_id, 'booking');
    if (!(await one('SELECT 1 FROM freight_forwarders WHERE id=$1 AND active', [b.forwarder_id], db))) {
      throw new HttpError(400, 'Choose a forwarder from the approved registry');
    }
    if (await one(`SELECT 1 FROM freight_bookings WHERE po_id=$1 AND COALESCE(consignment_id,0)=$2 AND status <> 'Cancelled'`, [id, cons?.id ?? 0], db)) {
      throw new HttpError(409, `There is already a booking for the ${target}. Cancel it to book again.`);
    }
    await db.query(
      `INSERT INTO freight_bookings (po_id, consignment_id, forwarder_id, mode, origin, destination, cargo_ready_date, cargo_details, requested_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, cons?.id ?? null, b.forwarder_id, b.mode, b.origin, b.destination, b.cargo_ready_date, b.cargo_details, req.user!.id],
    );
    await audit(db, req.user!.id, 'request_booking', 'purchase_order', po.po_number, { target, ...b });
  });
  res.status(201).json(await loadPO(id));
});

const confirmSchema = z.object({
  booking_ref: z.string().trim().min(1, 'Enter the booking reference'),
  vessel: z.string().trim().min(1, 'Enter the vessel or flight'),
  etd: date,
  eta: date,
}).refine((b) => b.eta >= b.etd, { message: 'ETA must be on or after ETD', path: ['eta'] });

followupRouter.post('/:id/bookings/:bid/confirm', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = confirmSchema.parse(req.body);
  await tx(async (db) => {
    const bk = await one('SELECT * FROM freight_bookings WHERE id=$1 AND po_id=$2 FOR UPDATE', [Number(req.params.bid), id], db);
    if (!bk) throw notFound('Booking');
    if (bk.status === 'Cancelled') throw new HttpError(400, 'This booking was cancelled');
    await db.query(
      `UPDATE freight_bookings SET status='Confirmed', booking_ref=$1, vessel=$2, etd=$3, eta=$4, confirmed_by=$5, confirmed_at=now() WHERE id=$6`,
      [b.booking_ref, b.vessel, b.etd, b.eta, req.user!.id, bk.id],
    );
    const po = await one('SELECT * FROM purchase_orders WHERE id=$1', [id], db);
    const cons = bk.consignment_id ? await one('SELECT * FROM po_consignments WHERE id=$1', [bk.consignment_id], db) : null;
    await applyShipment(db, po, cons, { vessel: b.vessel, etd: b.etd, eta: b.eta });
    await audit(db, req.user!.id, 'confirm_booking', 'purchase_order', po.po_number, b);
  });
  res.json(await loadPO(id));
});

followupRouter.post('/:id/bookings/:bid/cancel', lo, async (req, res) => {
  const id = Number(req.params.id);
  const bk = await one(`UPDATE freight_bookings SET status='Cancelled' WHERE id=$1 AND po_id=$2 AND status <> 'Cancelled' RETURNING id`, [Number(req.params.bid), id]);
  if (!bk) throw notFound('Booking');
  await audit(pool, req.user!.id, 'cancel_booking', 'purchase_order', id, { booking: bk.id });
  res.json(await loadPO(id));
});

// ---------- FR-IMP-004: supplier shipment notification ----------
const linkSchema = z.object({
  consignment_id: z.number().int().nullable().optional(),
  supplier_email: z.union([z.literal(''), z.string().trim().toLowerCase().email()]).default(''),
  days_valid: z.number().int().min(1).max(90).default(14),
});

followupRouter.post('/:id/supplier-links', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = linkSchema.parse(req.body ?? {});
  const token = crypto.randomBytes(24).toString('base64url');
  await tx(async (db) => {
    const { po, cons, target } = await shipment(db, id, b.consignment_id, 'supplier');
    if (await one(`SELECT 1 FROM supplier_notifications WHERE po_id=$1 AND COALESCE(consignment_id,0)=$2
        AND status IN ('Awaiting Supplier','Submitted','Correction Requested')`, [id, cons?.id ?? 0], db)) {
      throw new HttpError(409, `A supplier link for the ${target} is already open. Revoke it to send a new one.`);
    }
    await db.query(
      `INSERT INTO supplier_notifications (po_id, consignment_id, token, supplier_email, expires_at, created_by)
       VALUES ($1,$2,$3,$4, now() + make_interval(days => $5), $6)`,
      [id, cons?.id ?? null, token, b.supplier_email, b.days_valid, req.user!.id],
    );
    await audit(db, req.user!.id, 'create_supplier_link', 'purchase_order', po.po_number, { target, supplier_email: b.supplier_email });
  });
  res.status(201).json(await loadPO(id));
});

const reviewSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('confirm'), note: z.string().trim().default('') }),
  z.object({ action: z.literal('correction'), note: z.string().trim().min(1, 'Tell the supplier what to correct') }),
]);

followupRouter.post('/:id/supplier-links/:nid/review', lo, async (req, res) => {
  const id = Number(req.params.id);
  const b = reviewSchema.parse(req.body);
  await tx(async (db) => {
    const n = await one('SELECT * FROM supplier_notifications WHERE id=$1 AND po_id=$2 FOR UPDATE', [Number(req.params.nid), id], db);
    if (!n) throw notFound('Supplier notification');
    if (n.status !== 'Submitted') throw new HttpError(400, 'There is no supplier submission to review');
    const status = b.action === 'confirm' ? 'Confirmed' : 'Correction Requested';
    await db.query('UPDATE supplier_notifications SET status=$1, review_note=$2, reviewed_by=$3, reviewed_at=now() WHERE id=$4', [status, b.note, req.user!.id, n.id]);
    const po = await one('SELECT * FROM purchase_orders WHERE id=$1', [id], db);
    if (b.action === 'confirm') {
      const cons = n.consignment_id ? await one('SELECT * FROM po_consignments WHERE id=$1', [n.consignment_id], db) : null;
      await applyShipment(db, po, cons, { bl_awb: n.bl_awb, vessel: n.vessel, etd: n.etd, eta: n.eta, ship_date: n.ship_date });
      // Supplier attachments become PO documents, so they sit with the rest of the shipping paperwork.
      await db.query(
        `INSERT INTO documents (po_id, doc_type, file_id)
         SELECT $1, s.doc_type, s.file_id FROM supplier_notice_files s WHERE s.notice_id = $2
           AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.file_id = s.file_id)`, [id, n.id]);
    }
    await audit(db, req.user!.id, b.action === 'confirm' ? 'confirm_supplier_notice' : 'request_supplier_correction', 'purchase_order', po.po_number, { note: b.note });
  });
  res.json(await loadPO(id));
});

followupRouter.post('/:id/supplier-links/:nid/revoke', lo, async (req, res) => {
  const id = Number(req.params.id);
  await tx(async (db) => {
    const n = await one(`UPDATE supplier_notifications SET status='Revoked' WHERE id=$1 AND po_id=$2
      AND status IN ('Awaiting Supplier','Submitted','Correction Requested') RETURNING id`, [Number(req.params.nid), id], db);
    if (!n) throw new HttpError(400, 'This link is not open');
    await audit(db, req.user!.id, 'revoke_supplier_link', 'purchase_order', id, { notice: n.id });
  });
  res.json(await loadPO(id));
});
