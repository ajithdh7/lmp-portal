import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, query, tx } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { isAllowedMime, saveFile } from '../storage.js';
import { upload } from '../upload.js';
import { createActivities } from '../workflow.js';

/** Free issue material: lines keyed in by users (no SAP base document), each with attachments and its own clearance. */
export const freeIssuesRouter = Router();

export const FI_DOC_TYPES = ['Commercial Invoice', 'Packing List', 'Bill of Lading / AWB', 'Certificate of Origin', 'Delivery Note', 'Other'] as const;

// One row per free issue line with its consignment and clearance roll-up (same rules as po_overview for POs).
export const FI_BASE = `SELECT f.*, (f.eta - CURRENT_DATE) AS days_to_eta, u.name AS created_by_name,
    cl.whole_clearance_id AS clearance_id, cl.whole_clearance_ref AS clearance_ref, cl.clearance_count, cl.cleared_count,
    cl.total_steps, cl.closed_steps, cl.total_cost, cs.consignment_count, cs.arrived_count, cs.consigned_qty,
    CASE
      WHEN cl.clearance_count = 0 THEN 'Not Started'
      WHEN f.is_partial AND cs.consignment_count > 0 AND cl.cleared_count >= cs.consignment_count THEN 'Cleared'
      WHEN f.is_partial AND cl.cleared_count > 0 THEN 'Partially Cleared'
      WHEN NOT f.is_partial AND cl.cleared_count = cl.clearance_count THEN 'Cleared'
      ELSE 'In Progress'
    END AS clearance_status,
    CASE WHEN f.is_partial THEN cs.ready_count WHEN f.ship_status = 'Arrived' AND cl.clearance_count = 0 THEN 1 ELSE 0 END AS ready_to_clear,
    (SELECT count(*) FROM documents d WHERE d.fi_id = f.id)::int AS doc_count
  FROM free_issues f LEFT JOIN users u ON u.id = f.created_by
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS consignment_count, count(*) FILTER (WHERE x.arrived)::int AS arrived_count, COALESCE(sum(x.quantity), 0)::float AS consigned_qty,
      count(*) FILTER (WHERE x.arrived AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.fi_consignment_id = x.id))::int AS ready_count
    FROM fi_consignments x WHERE x.fi_id = f.id
  ) cs
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS clearance_count, count(*) FILTER (WHERE c.status = 'Cleared')::int AS cleared_count,
      min(c.id) FILTER (WHERE c.fi_consignment_id IS NULL) AS whole_clearance_id, min(c.ref) FILTER (WHERE c.fi_consignment_id IS NULL) AS whole_clearance_ref,
      (SELECT count(*) FROM activities a JOIN clearances c2 ON c2.id = a.clearance_id WHERE c2.fi_id = f.id)::int AS total_steps,
      (SELECT count(*) FROM activities a JOIN clearances c2 ON c2.id = a.clearance_id WHERE c2.fi_id = f.id AND a.status <> 'pending')::int AS closed_steps,
      (SELECT COALESCE(sum(a.amount), 0) FROM activities a JOIN clearances c2 ON c2.id = a.clearance_id WHERE c2.fi_id = f.id AND a.status = 'done')::float AS total_cost
    FROM clearances c WHERE c.fi_id = f.id
  ) cl`;
const FI_LIST = `SELECT * FROM (${FI_BASE}) x`;

freeIssuesRouter.get('/', async (req, res) => {
  const f = String(req.query.filter ?? 'all');
  const q = String(req.query.q ?? '').trim();
  const where: string[] = [];
  const params: unknown[] = [];
  if (f === 'open') where.push(`x.clearance_status <> 'Cleared'`);
  if (f === 'arrived') where.push('x.ready_to_clear > 0');
  if (f === 'partial') where.push('x.is_partial');
  if (q) {
    params.push(`%${q}%`);
    where.push('(x.fi_number ILIKE $1 OR x.customer ILIKE $1 OR x.project_code ILIKE $1 OR x.invoice_ref ILIKE $1 OR x.pl_ref ILIKE $1 OR x.agent_name ILIKE $1 OR x.ref ILIKE $1)');
  }
  res.json(await query(`${FI_LIST} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY x.created_at DESC, x.id DESC`, params));
});

export async function loadFI(id: number) {
  const fi = await one(`${FI_LIST} WHERE x.id = $1`, [id]);
  if (!fi) throw notFound('Free issue line');
  fi.consignments = await query(
    `SELECT fc.*, fc.quantity::float AS quantity, (fc.eta - CURRENT_DATE) AS days_to_eta, c.id AS clearance_id, c.ref AS clearance_ref, c.status AS clearance_status
     FROM fi_consignments fc LEFT JOIN clearances c ON c.fi_consignment_id = fc.id WHERE fc.fi_id = $1 ORDER BY fc.seq`, [id]);
  // Every clearance of the line (whole line or per consignment), for tracing FI no. -> consignment -> CLR ref -> steps and cost.
  fi.clearances = await query(
    `SELECT c.id, c.ref, c.status, c.created_at, c.cleared_at, c.fi_consignment_id, fc.seq AS consignment_seq, fc.bl_awb, u.name AS assigned_to_name,
       (SELECT count(*) FROM activities a WHERE a.clearance_id = c.id)::int AS total_steps,
       (SELECT count(*) FROM activities a WHERE a.clearance_id = c.id AND a.status <> 'pending')::int AS closed_steps,
       (SELECT a.name FROM activities a WHERE a.clearance_id = c.id AND a.status = 'pending' ORDER BY a.seq LIMIT 1) AS next_activity,
       (SELECT COALESCE(sum(amount), 0) FROM activities a WHERE a.clearance_id = c.id AND a.status = 'done')::float AS total_cost
     FROM clearances c LEFT JOIN fi_consignments fc ON fc.id = c.fi_consignment_id LEFT JOIN users u ON u.id = c.assigned_to
     WHERE c.fi_id = $1 ORDER BY fc.seq NULLS FIRST, c.id`, [id]);
  fi.documents = await query(
    `SELECT d.id, d.doc_type, d.created_at, f.id AS file_id, f.original_name, f.size_bytes FROM documents d JOIN files f ON f.id = d.file_id
     WHERE d.fi_id = $1 ORDER BY d.created_at`, [id]);
  fi.doc_types = FI_DOC_TYPES;
  return fi;
}

freeIssuesRouter.get('/:id', async (req, res) => { res.json(await loadFI(Number(req.params.id))); });

const text = (msg: string) => z.string().trim().min(1, msg);
const lineSchema = z.object({
  project_code: text('Enter the project number').max(40),
  customer: text('Enter the customer name').max(120),
  invoice_ref: text('Enter the invoice reference').max(60),
  invoice_amount: z.coerce.number({ message: 'Enter the invoice amount' }).min(0, 'Invoice amount cannot be negative'),
  currency: z.string().trim().toUpperCase().length(3).default('AED'),
  incoterms: z.string().trim().toUpperCase().max(10).default(''),
  pl_ref: z.string().trim().max(60).default(''),
  uom: text('Enter the unit of measure').max(20),
  quantity: z.coerce.number({ message: 'Enter the quantity' }).positive('Quantity must be more than 0'),
  origin: z.string().trim().max(80).default(''),
  destination: z.string().trim().max(80).default(''),
  ref: z.string().trim().max(60).default(''),
  agent_name: z.string().trim().max(120).default(''),
  notes: z.string().trim().max(1000).default(''),
});

freeIssuesRouter.post('/', requirePermission('shipment:update'), async (req, res) => {
  const b = lineSchema.parse(req.body);
  const id = await tx(async (db) => {
    const row = await one(`INSERT INTO free_issues (fi_number, project_code, customer, invoice_ref, invoice_amount, currency, incoterms, pl_ref, uom, quantity,
        origin, destination, ref, agent_name, notes, created_by)
      VALUES ('pending-' || gen_random_uuid(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [b.project_code, b.customer, b.invoice_ref, b.invoice_amount, b.currency, b.incoterms, b.pl_ref, b.uom, b.quantity, b.origin, b.destination, b.ref, b.agent_name, b.notes, req.user!.id], db);
    const num = `FI-${new Date().getFullYear()}-${String(row!.id).padStart(4, '0')}`;
    await db.query('UPDATE free_issues SET fi_number=$1 WHERE id=$2', [num, row!.id]);
    await audit(db, req.user!.id, 'create_free_issue', 'free_issue', num, b);
    return row!.id as number;
  });
  res.status(201).json(await loadFI(id));
});

const shipSchema = z.object({
  ship_status: z.enum(['Pending', 'In Transit', 'Arrived']).optional(),
  bl_awb: z.string().trim().max(60).optional(),
  eta: z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()).optional(),
});

freeIssuesRouter.patch('/:id', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const parsed = lineSchema.partial().merge(shipSchema).parse(req.body);
  // Only the fields actually sent change: zod defaults would otherwise blank the rest on a partial update.
  const b = Object.fromEntries(Object.entries(parsed).filter(([k]) => k in (req.body ?? {}))) as typeof parsed;
  await tx(async (db) => {
    const cur = await one(`SELECT f.*, (SELECT min(c.id) FROM clearances c WHERE c.fi_id = f.id) AS clr_id,
        EXISTS (SELECT 1 FROM clearances c WHERE c.fi_id = f.id) AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.fi_id = f.id AND c.status <> 'Cleared')
          AND (NOT f.is_partial OR NOT EXISTS (SELECT 1 FROM fi_consignments x WHERE x.fi_id = f.id AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.fi_consignment_id = x.id))) AS all_cleared
      FROM free_issues f WHERE f.id=$1 FOR UPDATE OF f`, [id], db);
    if (!cur) throw notFound('Free issue line');
    if (cur.all_cleared) throw new HttpError(409, 'This line is cleared and its costs are posted; it can no longer be changed');
    if (cur.is_partial && b.ship_status) throw new HttpError(400, 'This line ships in consignments: mark each consignment as arrived instead');
    if (cur.clr_id && b.ship_status && b.ship_status !== 'Arrived') throw new HttpError(409, 'This line already has a clearance, so it cannot be set back to in transit');
    const v = { ...cur, ...Object.fromEntries(Object.entries(b).filter(([, x]) => x !== undefined)) };
    await db.query(`UPDATE free_issues SET project_code=$1, customer=$2, invoice_ref=$3, invoice_amount=$4, currency=$5, incoterms=$6, pl_ref=$7, uom=$8, quantity=$9,
        origin=$10, destination=$11, ref=$12, agent_name=$13, notes=$14, ship_status=$15, bl_awb=$16, eta=$17,
        arrived_at = CASE WHEN $15 = 'Arrived' AND ship_status <> 'Arrived' THEN now() WHEN $15 <> 'Arrived' THEN NULL ELSE arrived_at END, updated_at=now() WHERE id=$18`,
      [v.project_code, v.customer, v.invoice_ref, v.invoice_amount, v.currency, v.incoterms, v.pl_ref, v.uom, v.quantity, v.origin, v.destination, v.ref, v.agent_name, v.notes,
        v.ship_status, v.bl_awb, v.eta, id]);
    await audit(db, req.user!.id, 'update_free_issue', 'free_issue', cur.fi_number, b);
  });
  res.json(await loadFI(id));
});

/** Attachment against one line (PDF, image, Word or Excel). */
freeIssuesRouter.post('/:id/documents', requirePermission('documents:upload'), upload.single('file'), async (req, res) => {
  const id = Number(req.params.id);
  const doc_type = String(req.body?.doc_type ?? '');
  if (!(FI_DOC_TYPES as readonly string[]).includes(doc_type)) throw new HttpError(400, 'Choose the document type');
  if (!req.file) throw new HttpError(400, 'Choose a file to attach');
  if (!isAllowedMime(req.file.mimetype)) throw new HttpError(400, 'Attach a PDF, image, Word or Excel file');
  if (!(await one('SELECT 1 FROM free_issues WHERE id=$1', [id]))) throw notFound('Free issue line');
  await tx(async (db) => {
    const file = await saveFile(req.file!, req.user!.id, db);
    await db.query('INSERT INTO documents (fi_id, doc_type, file_id) VALUES ($1,$2,$3)', [id, doc_type, file.id]);
    await audit(db, req.user!.id, 'upload_document', 'free_issue', id, { doc_type, name: req.file!.originalname });
  });
  res.status(201).json(await loadFI(id));
});

freeIssuesRouter.delete('/:id/documents/:did', requirePermission('documents:upload'), async (req, res) => {
  const id = Number(req.params.id);
  const fi = await one(`${FI_LIST} WHERE x.id = $1`, [id]);
  if (fi?.clearance_status === 'Cleared') throw new HttpError(409, 'This line is cleared; its documents are locked');
  const row = await one('DELETE FROM documents WHERE id=$1 AND fi_id=$2 RETURNING id', [Number(req.params.did), id]);
  if (!row) throw notFound('Document');
  res.json(await loadFI(id));
});

// ---------- Consignments: one free issue line shipped in several lots ----------
const date = z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable());
const consSchema = z.object({
  quantity: z.coerce.number().positive('Quantity must be more than 0').nullable().optional(),
  bl_awb: z.string().trim().max(60).optional(),
  vessel: z.string().trim().max(80).optional(),
  etd: date.optional(),
  eta: date.optional(),
  weight: z.string().trim().max(40).optional(),
  arrived: z.boolean().optional(),
});

async function checkQty(db: any, fiId: number, exceptId: number | null, qty: number | null | undefined) {
  if (qty == null) return;
  const r = (await one(`SELECT f.quantity::float AS total, COALESCE((SELECT sum(quantity) FROM fi_consignments WHERE fi_id = f.id AND id <> COALESCE($2, 0)), 0)::float AS used
    FROM free_issues f WHERE f.id = $1`, [fiId, exceptId], db))!;
  if (r.used + qty > r.total + 1e-9) throw new HttpError(400, `Consignment quantities would exceed the line quantity (${r.total}); ${r.total - r.used} left to allocate`);
}

async function syncShipStatus(db: any, fiId: number) {
  const r = (await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE arrived)::int AS a FROM fi_consignments WHERE fi_id = $1`, [fiId], db))!;
  const st = r.n && r.a === r.n ? 'Arrived' : r.a > 0 ? 'Partial' : 'In Transit';
  await db.query(`UPDATE free_issues SET ship_status = $1, arrived_at = CASE WHEN $1 = 'Arrived' THEN COALESCE(arrived_at, now()) ELSE NULL END, updated_at = now() WHERE id = $2`, [st, fiId]);
}

freeIssuesRouter.post('/:id/consignments', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = consSchema.parse(req.body);
  await tx(async (db) => {
    const fi = await one('SELECT * FROM free_issues WHERE id = $1 FOR UPDATE', [id], db);
    if (!fi) throw notFound('Free issue line');
    if (await one('SELECT 1 FROM clearances WHERE fi_id = $1 AND fi_consignment_id IS NULL', [id], db)) {
      throw new HttpError(400, 'This line is already being cleared as one shipment, so it cannot be split into consignments');
    }
    await checkQty(db, id, null, b.quantity);
    const { next } = (await one('SELECT COALESCE(max(seq), 0) + 1 AS next FROM fi_consignments WHERE fi_id = $1', [id], db))!;
    await db.query(`INSERT INTO fi_consignments (fi_id, seq, quantity, bl_awb, vessel, etd, eta, weight, arrived, arrived_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $9 THEN now() END)`,
      [id, next, b.quantity ?? null, b.bl_awb ?? '', b.vessel ?? '', b.etd ?? null, b.eta ?? null, b.weight ?? '', b.arrived ?? false]);
    await db.query('UPDATE free_issues SET is_partial = TRUE WHERE id = $1', [id]);
    await syncShipStatus(db, id);
    await audit(db, req.user!.id, 'add_consignment', 'free_issue', fi.fi_number, { seq: next, ...b });
  });
  res.status(201).json(await loadFI(id));
});

freeIssuesRouter.patch('/:id/consignments/:cid', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = consSchema.parse(req.body);
  await tx(async (db) => {
    const c = await one('SELECT fc.*, c.id AS clr_id, c.status AS clr_status FROM fi_consignments fc LEFT JOIN clearances c ON c.fi_consignment_id = fc.id WHERE fc.id = $1 AND fc.fi_id = $2 FOR UPDATE OF fc', [Number(req.params.cid), id], db);
    if (!c) throw notFound('Consignment');
    if (c.clr_status === 'Cleared') throw new HttpError(409, 'This consignment is cleared and its costs are posted; it can no longer be changed');
    const arrived = b.arrived ?? c.arrived;
    if (c.clr_id && !arrived) throw new HttpError(409, 'This consignment already has a clearance, so it cannot be set back to in transit');
    if (b.quantity !== undefined) await checkQty(db, id, c.id, b.quantity);
    await db.query(`UPDATE fi_consignments SET quantity=$1, bl_awb=$2, vessel=$3, etd=$4, eta=$5, weight=$6, arrived=$7,
        arrived_at = CASE WHEN $7 AND NOT arrived THEN now() WHEN NOT $7 THEN NULL ELSE arrived_at END WHERE id=$8`,
      [b.quantity !== undefined ? b.quantity : c.quantity, b.bl_awb ?? c.bl_awb, b.vessel ?? c.vessel, b.etd !== undefined ? b.etd : c.etd,
        b.eta !== undefined ? b.eta : c.eta, b.weight ?? c.weight, arrived, c.id]);
    await syncShipStatus(db, id);
    await audit(db, req.user!.id, 'update_consignment', 'free_issue', id, { seq: c.seq, ...b });
  });
  res.json(await loadFI(id));
});

freeIssuesRouter.delete('/:id/consignments/:cid', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  await tx(async (db) => {
    const c = await one('SELECT * FROM fi_consignments WHERE id = $1 AND fi_id = $2 FOR UPDATE', [Number(req.params.cid), id], db);
    if (!c) throw notFound('Consignment');
    if (await one('SELECT 1 FROM clearances WHERE fi_consignment_id = $1', [c.id], db)) throw new HttpError(409, 'This consignment has a clearance and cannot be removed');
    await db.query('DELETE FROM fi_consignments WHERE id = $1', [c.id]);
    const left = (await one('SELECT count(*)::int AS n FROM fi_consignments WHERE fi_id = $1', [id], db))!.n;
    if (left) await syncShipStatus(db, id);
    else await db.query(`UPDATE free_issues SET is_partial = FALSE, ship_status = 'Pending', arrived_at = NULL WHERE id = $1`, [id]);
    await audit(db, req.user!.id, 'remove_consignment', 'free_issue', id, { seq: c.seq });
  });
  res.json(await loadFI(id));
});

/**
 * "Convert to clearance": same import steps, reference and cost posting as a PO clearance.
 * A line shipped in one lot is cleared as a whole; a line in consignments clears each arrived consignment (pass consignment_id).
 */
const convertSchema = z.object({ consignment_id: z.number().int().optional() });

freeIssuesRouter.post('/:id/clearance', requirePermission('clearance:create'), async (req, res) => {
  const id = Number(req.params.id);
  const { consignment_id } = convertSchema.parse(req.body ?? {});
  const out = await tx(async (db) => {
    const fi = await one('SELECT * FROM free_issues WHERE id=$1 FOR UPDATE', [id], db);
    if (!fi) throw notFound('Free issue line');
    let cons: any = null;
    if (fi.is_partial) {
      if (!consignment_id) throw new HttpError(400, 'This line ships in consignments: choose the consignment to clear');
      cons = await one('SELECT * FROM fi_consignments WHERE id = $1 AND fi_id = $2', [consignment_id, id], db);
      if (!cons) throw notFound('Consignment');
      if (!cons.arrived) throw new HttpError(400, `Consignment ${cons.seq} has not arrived yet`);
      if (await one('SELECT 1 FROM clearances WHERE fi_consignment_id = $1', [cons.id], db)) throw new HttpError(409, `Consignment ${cons.seq} already has a clearance`);
    } else {
      if (consignment_id) throw new HttpError(400, 'This line ships in one lot; it is cleared as a whole');
      if (await one('SELECT 1 FROM clearances WHERE fi_id=$1', [id], db)) throw new HttpError(409, 'A clearance already exists for this line');
      if (fi.ship_status !== 'Arrived') throw new HttpError(400, 'Clearance can start once the material has arrived');
    }
    const customs = await one(`SELECT id FROM users WHERE role='customs' AND active ORDER BY id LIMIT 1`, [], db);
    const row = await one(`INSERT INTO clearances (ref, fi_id, fi_consignment_id, assigned_to, created_by) VALUES ('pending-' || gen_random_uuid(), $1, $2, $3, $4) RETURNING id`,
      [id, cons?.id ?? null, customs?.id ?? null, req.user!.id], db);
    const ref = `CLR-${new Date().getFullYear()}-${String(row!.id).padStart(4, '0')}`;
    await db.query('UPDATE clearances SET ref=$1 WHERE id=$2', [ref, row!.id]);
    await createActivities(db, 'IMPORT', { clearanceId: row!.id });
    await audit(db, req.user!.id, 'create', 'clearance', ref, { free_issue: fi.fi_number, consignment: cons?.seq ?? 'whole line' });
    return { id: row!.id, ref, consignment_seq: cons?.seq ?? null };
  });
  res.status(201).json(out);
});
