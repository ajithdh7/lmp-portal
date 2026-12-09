import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, pool, query, tx } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { isAllowedMime, saveFile } from '../storage.js';
import { upload } from '../upload.js';
import { followupsFor } from '../followup.js';
import { createActivities } from '../workflow.js';

export const posRouter = Router();

const PO_LIST = `SELECT * FROM po_overview p`;

posRouter.get('/', async (req, res) => {
  const f = String(req.query.filter ?? 'all');
  const q = String(req.query.q ?? '').trim();
  const where: string[] = [];
  const params: unknown[] = [];
  if (f === 'partial') where.push('p.is_partial');
  if (f === 'arrived') where.push(`p.ship_status = 'Arrived'`);
  if (f === 'not-started') where.push('p.clearance_count = 0');
  if (f === 'open') where.push(`p.clearance_status <> 'Cleared'`);
  if (f === 'mine') { params.push(req.user!.id); where.push(`p.logistics_officer_id = $${params.length}`); }
  if (q) {
    params.push(`%${q}%`);
    const n = `$${params.length}`;
    where.push(`(p.po_number ILIKE ${n} OR p.vendor ILIKE ${n} OR p.project_code ILIKE ${n})`);
  }
  const rows = await query(`${PO_LIST} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.created_at DESC, p.id DESC`, params);
  const fu = await followupsFor(rows);
  let out = rows.map((r) => ({ ...r, followup: fu.get(r.id) }));
  if (f === 'action') out = out.filter((r) => r.clearance_status === 'Not Started' && (r.followup?.needs_action || r.followup?.prefiling));
  res.json(out);
});

export async function loadPO(id: number) {
  const po = await one(`${PO_LIST} WHERE p.id = $1`, [id]);
  if (!po) throw notFound('Purchase order');
  po.consignments = await query(
    `SELECT pc.*, c.id AS clearance_id, c.ref AS clearance_ref, c.status AS clearance_status
     FROM po_consignments pc LEFT JOIN clearances c ON c.consignment_id = pc.id WHERE pc.po_id = $1 ORDER BY pc.seq`,
    [id],
  );
  po.clearances = await query(
    `SELECT c.id, c.ref, c.status, c.created_at, c.cleared_at, c.consignment_id, pc.seq AS consignment_seq, pc.bl_awb,
       u.name AS assigned_to_name,
       (SELECT count(*) FROM activities a WHERE a.clearance_id = c.id)::int AS total_steps,
       (SELECT count(*) FROM activities a WHERE a.clearance_id = c.id AND a.status <> 'pending')::int AS closed_steps,
       (SELECT COALESCE(sum(amount),0) FROM activities a WHERE a.clearance_id = c.id AND a.status = 'done') AS total_cost
     FROM clearances c LEFT JOIN po_consignments pc ON pc.id = c.consignment_id LEFT JOIN users u ON u.id = c.assigned_to
     WHERE c.po_id = $1 ORDER BY pc.seq NULLS FIRST, c.id`,
    [id],
  );
  po.followup = (await followupsFor([po])).get(po.id);
  po.bookings = await query(
    `SELECT b.*, f.name AS forwarder_name, f.email AS forwarder_email, pc.seq AS consignment_seq, u.name AS requested_by_name
     FROM freight_bookings b JOIN freight_forwarders f ON f.id = b.forwarder_id LEFT JOIN po_consignments pc ON pc.id = b.consignment_id
     LEFT JOIN users u ON u.id = b.requested_by WHERE b.po_id = $1 ORDER BY b.id DESC`, [id]);
  po.supplier_notices = await query(
    `SELECT n.*, pc.seq AS consignment_seq, u.name AS reviewed_by_name FROM supplier_notifications n
     LEFT JOIN po_consignments pc ON pc.id = n.consignment_id LEFT JOIN users u ON u.id = n.reviewed_by
     WHERE n.po_id = $1 ORDER BY n.id DESC`, [id]);
  const nfiles = await query(
    `SELECT s.id, s.notice_id, s.doc_type, s.file_id, f.original_name, f.size_bytes, f.mime_type FROM supplier_notice_files s
     JOIN files f ON f.id = s.file_id JOIN supplier_notifications n ON n.id = s.notice_id WHERE n.po_id = $1 ORDER BY s.id`, [id]);
  for (const n of po.supplier_notices) n.files = nfiles.filter((f) => f.notice_id === n.id);
  po.rfqs = await query(
    `SELECT r.*, pc.seq AS consignment_seq, f.original_name AS packing_name, u.name AS created_by_name FROM freight_rfqs r
     LEFT JOIN po_consignments pc ON pc.id = r.consignment_id LEFT JOIN files f ON f.id = r.packing_list_file_id
     LEFT JOIN users u ON u.id = r.created_by WHERE r.po_id = $1 ORDER BY r.id DESC`, [id]);
  const recips = await query(
    `SELECT x.*, f.name, f.email FROM freight_rfq_recipients x JOIN freight_forwarders f ON f.id = x.forwarder_id
     JOIN freight_rfqs r ON r.id = x.rfq_id WHERE r.po_id = $1 ORDER BY f.name`, [id]);
  for (const r of po.rfqs) r.recipients = recips.filter((x) => x.rfq_id === r.id);
  po.messages = await query(
    `SELECT m.*, u.name AS sent_by_name FROM outbound_messages m LEFT JOIN users u ON u.id = m.sent_by WHERE m.po_id = $1 ORDER BY m.created_at DESC, m.id DESC`, [id]);
  const last = (key: 'booking_id' | 'notice_id', ref: number) => po.messages.find((m: any) => m[key] === ref && m.status !== 'failed') ?? null;
  for (const b of po.bookings) b.last_message = last('booking_id', b.id);
  for (const n of po.supplier_notices) n.last_message = last('notice_id', n.id);
  for (const r of po.rfqs) {
    const sent = po.messages.filter((m: any) => m.rfq_id === r.id && m.status !== 'failed');
    r.last_message = sent[0] ?? null;
    r.sent_count = new Set(sent.map((m: any) => m.to_addr)).size;
  }
  po.documents = await query(
    `SELECT d.id, d.doc_type, d.created_at, f.id AS file_id, f.original_name FROM documents d JOIN files f ON f.id = d.file_id
     WHERE d.po_id = $1 ORDER BY d.created_at`,
    [id],
  );
  return po;
}

posRouter.get('/:id', async (req, res) => {
  res.json(await loadPO(Number(req.params.id)));
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const shipSchema = z.object({
  ship_status: z.enum(['Pending', 'In Transit', 'Arrived']).optional(),
  bl_awb: z.string().trim().optional(),
  vessel: z.string().trim().optional(),
  etd: date.nullable().optional(),
  eta: date.nullable().optional(),
  ship_date: date.nullable().optional(),
});

/** Status and shipment details of a full (non-partial) PO. Fields left out keep their value. */
posRouter.patch('/:id/shipment', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = shipSchema.parse(req.body);
  const po = await one('SELECT * FROM purchase_orders WHERE id = $1', [id]);
  if (!po) throw notFound('Purchase order');
  if (po.is_partial && b.ship_status) throw new HttpError(400, 'For partial shipments, mark each consignment as arrived instead');
  const pick = <K extends keyof typeof b>(k: K) => (b[k] !== undefined ? b[k] : po[k]);
  await pool.query('UPDATE purchase_orders SET ship_status=$1, bl_awb=$2, vessel=$3, etd=$4, eta=$5, ship_date=$6, updated_at=now() WHERE id=$7', [
    pick('ship_status'), pick('bl_awb'), pick('vessel'), pick('etd'), pick('eta'), pick('ship_date'), id,
  ]);
  await audit(pool, req.user!.id, 'update_shipment', 'purchase_order', id, b);
  res.json(await loadPO(id));
});

const detailsSchema = z.object({
  incoterms: z.string().trim().toUpperCase().max(20).optional(),
  logistics_officer_id: z.number().int().nullable().optional(),
});

/** Incoterm override (when SAP had none) and the assigned Logistics Officer. */
posRouter.patch('/:id/details', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = detailsSchema.parse(req.body);
  const po = await one('SELECT * FROM purchase_orders WHERE id = $1', [id]);
  if (!po) throw notFound('Purchase order');
  if (b.logistics_officer_id && !(await one(`SELECT 1 FROM users WHERE id=$1 AND role IN ('logistics','admin') AND active`, [b.logistics_officer_id]))) {
    throw new HttpError(400, 'Choose an active Logistics Officer');
  }
  await pool.query('UPDATE purchase_orders SET incoterms=$1, logistics_officer_id=$2, updated_at=now() WHERE id=$3', [
    b.incoterms ?? po.incoterms, b.logistics_officer_id !== undefined ? b.logistics_officer_id : po.logistics_officer_id, id,
  ]);
  await audit(pool, req.user!.id, 'update_details', 'purchase_order', id, b);
  res.json(await loadPO(id));
});

/** Turns a full shipment into a partial one with a first consignment covering 100%. */
posRouter.post('/:id/split', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  await tx(async (db) => {
    const po = await one('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [id], db);
    if (!po) throw notFound('Purchase order');
    if (po.is_partial) throw new HttpError(400, 'This PO is already a partial shipment');
    await db.query(`UPDATE purchase_orders SET is_partial = TRUE, ship_status = 'Partial', updated_at=now() WHERE id=$1`, [id]);
    const c1 = await one(
      `INSERT INTO po_consignments (po_id, seq, qty_pct, eta, arrived, arrived_at, bl_awb, vessel, etd, ship_date)
       VALUES ($1, 1, 100, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [id, po.eta, po.ship_status === 'Arrived', po.ship_status === 'Arrived' ? new Date() : null, po.bl_awb, po.vessel, po.etd, po.ship_date],
      db,
    );
    // A clearance, booking or supplier notice for the whole PO now belongs to consignment 1.
    for (const t of ['clearances', 'freight_bookings', 'supplier_notifications']) {
      await db.query(`UPDATE ${t} SET consignment_id = $1 WHERE po_id = $2 AND consignment_id IS NULL`, [c1.id, id]);
    }
    await audit(db, req.user!.id, 'split', 'purchase_order', id);
  });
  res.json(await loadPO(id));
});

const consSchema = z.object({
  bl_awb: z.string().trim().default(''),
  vessel: z.string().trim().default(''),
  qty_pct: z.number().min(0).max(100).nullable().default(null),
  eta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  weight: z.string().trim().default(''),
  etd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  ship_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
});

posRouter.post('/:id/consignments', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = consSchema.parse(req.body);
  await tx(async (db) => {
    const po = await one('SELECT id, is_partial FROM purchase_orders WHERE id = $1 FOR UPDATE', [id], db);
    if (!po) throw notFound('Purchase order');
    if (!po.is_partial && (await one('SELECT 1 FROM clearances WHERE po_id = $1', [id], db))) {
      throw new HttpError(400, 'This PO already has a clearance for the whole shipment. Use "Split to partial" first.');
    }
    const { next } = (await one('SELECT COALESCE(max(seq),0)+1 AS next FROM po_consignments WHERE po_id=$1', [id], db))!;
    await db.query('INSERT INTO po_consignments (po_id, seq, bl_awb, vessel, qty_pct, eta, weight, etd, ship_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
      id, next, b.bl_awb, b.vessel, b.qty_pct, b.eta, b.weight, b.etd, b.ship_date,
    ]);
    await db.query(`UPDATE purchase_orders SET is_partial = TRUE, ship_status = 'Partial', updated_at=now() WHERE id=$1`, [id]);
    await audit(db, req.user!.id, 'add_consignment', 'purchase_order', id, b);
  });
  res.status(201).json(await loadPO(id));
});

// No defaults here: a field left out of a PATCH keeps its stored value.
const consPatch = z.object({
  bl_awb: z.string().trim().optional(),
  vessel: z.string().trim().optional(),
  qty_pct: z.number().min(0).max(100).nullable().optional(),
  eta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  weight: z.string().trim().optional(),
  etd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  ship_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  arrived: z.boolean().optional(),
});

posRouter.patch('/:id/consignments/:cid', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = consPatch.parse(req.body);
  await tx(async (db) => {
    const c = await one('SELECT * FROM po_consignments WHERE id=$1 AND po_id=$2 FOR UPDATE', [Number(req.params.cid), id], db);
    if (!c) throw notFound('Consignment');
    const arrived = b.arrived ?? c.arrived;
    if (c.arrived && !arrived && (await one('SELECT 1 FROM clearances WHERE consignment_id = $1', [c.id], db))) {
      throw new HttpError(409, 'This consignment already has a clearance, so it cannot be set back to in transit');
    }
    await db.query(
      `UPDATE po_consignments SET bl_awb=$1, vessel=$2, qty_pct=$3, eta=$4, weight=$5, arrived=$6,
         arrived_at = CASE WHEN $6 AND NOT arrived THEN now() WHEN NOT $6 THEN NULL ELSE arrived_at END, etd=$8, ship_date=$9 WHERE id=$7`,
      [b.bl_awb ?? c.bl_awb, b.vessel ?? c.vessel, b.qty_pct !== undefined ? b.qty_pct : c.qty_pct, b.eta !== undefined ? b.eta : c.eta,
        b.weight ?? c.weight, arrived, c.id, b.etd !== undefined ? b.etd : c.etd, b.ship_date !== undefined ? b.ship_date : c.ship_date],
    );
    const { all_arrived } = (await one('SELECT bool_and(arrived) AS all_arrived FROM po_consignments WHERE po_id=$1', [id], db))!;
    await db.query('UPDATE purchase_orders SET ship_status=$1, updated_at=now() WHERE id=$2', [all_arrived ? 'Arrived' : 'Partial', id]);
    await audit(db, req.user!.id, 'update_consignment', 'purchase_order', id, { seq: c.seq, ...b });
  });
  res.json(await loadPO(id));
});

const docSchema = z.object({ doc_type: z.string().trim().min(1) });

posRouter.post('/:id/documents', requirePermission('documents:upload'), upload.single('file'), async (req, res) => {
  const id = Number(req.params.id);
  const { doc_type } = docSchema.parse(req.body);
  if (!req.file) throw new HttpError(400, 'Choose a file to upload');
  if (!isAllowedMime(req.file.mimetype)) throw new HttpError(400, 'Upload a PDF, image, Word or Excel file');
  if (!(await one('SELECT id FROM purchase_orders WHERE id=$1', [id]))) throw notFound('Purchase order');
  await tx(async (db) => {
    const file = await saveFile(req.file!, req.user!.id, db);
    await db.query('INSERT INTO documents (po_id, doc_type, file_id) VALUES ($1,$2,$3)', [id, doc_type, file.id]);
    await audit(db, req.user!.id, 'upload_document', 'purchase_order', id, { doc_type });
  });
  res.status(201).json(await loadPO(id));
});

/**
 * "Convert to clearance": opens CLR-YYYY-NNNN with the configured import steps.
 * A full shipment gets one clearance for the whole PO. A partial shipment gets one clearance per
 * arrived consignment (pass consignment_id), each with its own steps, references and costs.
 */
const convertSchema = z.object({ consignment_id: z.number().int().optional() });

posRouter.post('/:id/clearance', requirePermission('clearance:create'), async (req, res) => {
  const id = Number(req.params.id);
  const { consignment_id } = convertSchema.parse(req.body ?? {});
  const clr = await tx(async (db) => {
    const po = await one('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [id], db);
    if (!po) throw notFound('Purchase order');
    let cons: { id: number; seq: number } | undefined;
    if (po.is_partial) {
      if (!consignment_id) throw new HttpError(400, 'This is a partial shipment: choose the consignment to clear');
      const c = await one('SELECT * FROM po_consignments WHERE id = $1 AND po_id = $2', [consignment_id, id], db);
      if (!c) throw notFound('Consignment');
      if (!c.arrived) throw new HttpError(400, `Consignment ${c.seq} has not arrived yet`);
      if (await one('SELECT 1 FROM clearances WHERE consignment_id = $1', [c.id], db)) {
        throw new HttpError(409, `Consignment ${c.seq} already has a clearance`);
      }
      cons = c;
    } else {
      if (consignment_id) throw new HttpError(400, 'This PO is a full shipment; it is cleared as a whole');
      if (await one('SELECT 1 FROM clearances WHERE po_id = $1', [id], db)) throw new HttpError(409, 'A clearance already exists for this PO');
      if (po.ship_status !== 'Arrived') throw new HttpError(400, 'Clearance can start once the shipment has arrived');
    }
    const customs = await one(`SELECT id FROM users WHERE role='customs' AND active ORDER BY id LIMIT 1`, [], db);
    const row = await one(
      `INSERT INTO clearances (ref, po_id, consignment_id, assigned_to, created_by) VALUES ('pending-' || gen_random_uuid(), $1, $2, $3, $4) RETURNING id`,
      [id, cons?.id ?? null, customs?.id ?? null, req.user!.id],
      db,
    );
    const ref = `CLR-${new Date().getFullYear()}-${String(row.id).padStart(4, '0')}`;
    await db.query('UPDATE clearances SET ref=$1 WHERE id=$2', [ref, row.id]);
    await createActivities(db, 'IMPORT', { clearanceId: row.id });
    await audit(db, req.user!.id, 'create', 'clearance', ref, { po: po.po_number, consignment: cons?.seq ?? 'whole PO' });
    return { id: row.id, ref, consignment_seq: cons?.seq ?? null };
  });
  res.status(201).json(clr);
});
