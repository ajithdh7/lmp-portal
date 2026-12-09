import { Router } from 'express';
import { z } from 'zod';
import { audit, one, tx } from '../db.js';
import { HttpError } from '../errors.js';
import { notifyLogistics } from '../followup.js';

/**
 * Public supplier portal (FR-IMP-004). No sign-in: the unguessable link token is the credential,
 * and it only reaches the one shipment it was issued for. It expires and can be revoked.
 */
export const supplierRouter = Router();

async function load(token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new HttpError(404, 'This link is not valid');
  const n = await one(
    `SELECT n.*, p.po_number, p.vendor, p.incoterms, p.is_partial, pc.seq AS consignment_seq,
       (SELECT count(*) FROM po_consignments WHERE po_id = p.id)::int AS consignment_total
     FROM supplier_notifications n JOIN purchase_orders p ON p.id = n.po_id LEFT JOIN po_consignments pc ON pc.id = n.consignment_id
     WHERE n.token = $1`, [token]);
  if (!n || n.status === 'Revoked') throw new HttpError(404, 'This link is not valid or was withdrawn. Please contact Fabtech Engineering logistics.');
  return n;
}

const view = (n: any) => ({
  po_number: n.po_number, vendor: n.vendor, incoterms: n.incoterms, consignment_seq: n.consignment_seq, consignment_total: n.consignment_total,
  status: n.status, expired: new Date(n.expires_at) < new Date(), expires_at: n.expires_at, review_note: n.status === 'Correction Requested' ? n.review_note : '',
  ship_date: n.ship_date, bl_awb: n.bl_awb, etd: n.etd, eta: n.eta, vessel: n.vessel, mode: n.mode, supplier_note: n.supplier_note, submitted_at: n.submitted_at,
});

supplierRouter.get('/:token', async (req, res) => {
  res.json(view(await load(req.params.token)));
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date');
const submitSchema = z.object({
  ship_date: date,
  bl_awb: z.string().trim().min(3, 'Enter the BL / AWB number').max(60),
  etd: date,
  eta: date,
  mode: z.enum(['Sea', 'Air', 'Road']),
  vessel: z.string().trim().min(2, 'Enter the vessel or flight').max(80),
  supplier_note: z.string().trim().max(1000).default(''),
}).refine((b) => b.eta >= b.etd, { message: 'ETA must be on or after ETD', path: ['eta'] });

supplierRouter.post('/:token', async (req, res) => {
  const n = await load(req.params.token);
  const b = submitSchema.parse(req.body);
  if (new Date(n.expires_at) < new Date()) throw new HttpError(410, 'This link has expired. Please ask Fabtech Engineering logistics for a new one.');
  if (!['Awaiting Supplier', 'Correction Requested'].includes(n.status)) {
    throw new HttpError(409, n.status === 'Submitted' ? 'Thank you, these details were already submitted and are being reviewed.' : 'These shipment details were already confirmed.');
  }
  await tx(async (db) => {
    await db.query(
      `UPDATE supplier_notifications SET status='Submitted', ship_date=$1, bl_awb=$2, etd=$3, eta=$4, mode=$5, vessel=$6, supplier_note=$7, submitted_at=now()
       WHERE id=$8`,
      [b.ship_date, b.bl_awb, b.etd, b.eta, b.mode, b.vessel, b.supplier_note, n.id],
    );
    const what = n.consignment_seq ? `${n.po_number} consignment ${n.consignment_seq}` : n.po_number;
    await notifyLogistics(db, n.po_id, `Supplier shipment notice: ${what}`,
      `${n.vendor} submitted BL/AWB ${b.bl_awb}, ${b.vessel}, ETD ${b.etd}, ETA ${b.eta}. Review and confirm.`, `/pos/${n.po_id}`);
    await audit(db, null, 'supplier_submitted', 'purchase_order', n.po_number, { notice: n.id, bl_awb: b.bl_awb });
  });
  res.json(view(await load(req.params.token)));
});
