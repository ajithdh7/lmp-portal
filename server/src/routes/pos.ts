import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, pool, query, tx } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { isAllowedMime, saveFile } from '../storage.js';
import { upload } from '../upload.js';
import { createActivities } from '../workflow.js';

export const posRouter = Router();

const PO_LIST = `SELECT p.*, c.id AS clearance_id, c.ref AS clearance_ref,
    COALESCE(c.status, 'Not Started') AS clearance_status,
    (CURRENT_DATE - COALESCE(p.po_date, p.created_at::date)) AS days_outstanding,
    (SELECT count(*) FROM po_consignments pc WHERE pc.po_id = p.id) AS consignment_count,
    (SELECT count(*) FROM po_consignments pc WHERE pc.po_id = p.id AND pc.arrived) AS arrived_count
  FROM purchase_orders p LEFT JOIN clearances c ON c.po_id = p.id`;

posRouter.get('/', async (req, res) => {
  const f = String(req.query.filter ?? 'all');
  const q = String(req.query.q ?? '').trim();
  const where: string[] = [];
  const params: unknown[] = [];
  if (f === 'partial') where.push('p.is_partial');
  if (f === 'arrived') where.push(`p.ship_status = 'Arrived'`);
  if (f === 'not-started') where.push('c.id IS NULL');
  if (f === 'open') where.push(`COALESCE(c.status,'') <> 'Cleared'`);
  if (q) {
    params.push(`%${q}%`);
    where.push(`(p.po_number ILIKE $1 OR p.vendor ILIKE $1 OR p.project_code ILIKE $1)`);
  }
  res.json(await query(`${PO_LIST} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.created_at DESC, p.id DESC`, params));
});

async function loadPO(id: number) {
  const po = await one(`${PO_LIST} WHERE p.id = $1`, [id]);
  if (!po) throw notFound('Purchase order');
  po.consignments = await query('SELECT * FROM po_consignments WHERE po_id = $1 ORDER BY seq', [id]);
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

const shipSchema = z.object({ ship_status: z.enum(['Pending', 'In Transit', 'Arrived']) });

posRouter.patch('/:id/shipment', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const { ship_status } = shipSchema.parse(req.body);
  const po = await one('SELECT is_partial FROM purchase_orders WHERE id = $1', [id]);
  if (!po) throw notFound('Purchase order');
  if (po.is_partial) throw new HttpError(400, 'For partial shipments, mark each consignment as arrived instead');
  await pool.query('UPDATE purchase_orders SET ship_status=$1, updated_at=now() WHERE id=$2', [ship_status, id]);
  await audit(pool, req.user!.id, 'ship_status', 'purchase_order', id, { ship_status });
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
    await db.query('INSERT INTO po_consignments (po_id, seq, qty_pct, eta, arrived) VALUES ($1, 1, 100, $2, $3)', [
      id, po.eta, po.ship_status === 'Arrived',
    ]);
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
});

posRouter.post('/:id/consignments', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = consSchema.parse(req.body);
  await tx(async (db) => {
    const po = await one('SELECT id FROM purchase_orders WHERE id = $1 FOR UPDATE', [id], db);
    if (!po) throw notFound('Purchase order');
    const { next } = (await one('SELECT COALESCE(max(seq),0)+1 AS next FROM po_consignments WHERE po_id=$1', [id], db))!;
    await db.query('INSERT INTO po_consignments (po_id, seq, bl_awb, vessel, qty_pct, eta, weight) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      id, next, b.bl_awb, b.vessel, b.qty_pct, b.eta, b.weight,
    ]);
    await db.query(`UPDATE purchase_orders SET is_partial = TRUE, ship_status = 'Partial', updated_at=now() WHERE id=$1`, [id]);
    await audit(db, req.user!.id, 'add_consignment', 'purchase_order', id, b);
  });
  res.status(201).json(await loadPO(id));
});

const consPatch = consSchema.partial().extend({ arrived: z.boolean().optional() });

posRouter.patch('/:id/consignments/:cid', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = consPatch.parse(req.body);
  await tx(async (db) => {
    const c = await one('SELECT * FROM po_consignments WHERE id=$1 AND po_id=$2 FOR UPDATE', [Number(req.params.cid), id], db);
    if (!c) throw notFound('Consignment');
    const arrived = b.arrived ?? c.arrived;
    await db.query(
      `UPDATE po_consignments SET bl_awb=$1, vessel=$2, qty_pct=$3, eta=$4, weight=$5, arrived=$6,
         arrived_at = CASE WHEN $6 AND NOT arrived THEN now() WHEN NOT $6 THEN NULL ELSE arrived_at END WHERE id=$7`,
      [b.bl_awb ?? c.bl_awb, b.vessel ?? c.vessel, b.qty_pct !== undefined ? b.qty_pct : c.qty_pct, b.eta !== undefined ? b.eta : c.eta,
        b.weight ?? c.weight, arrived, c.id],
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

/** "Convert to clearance": opens CLR-YYYY-NNNN with the configured import steps. */
posRouter.post('/:id/clearance', requirePermission('clearance:create'), async (req, res) => {
  const id = Number(req.params.id);
  const clr = await tx(async (db) => {
    const po = await one('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [id], db);
    if (!po) throw notFound('Purchase order');
    if (await one('SELECT id FROM clearances WHERE po_id = $1', [id], db)) throw new HttpError(409, 'A clearance already exists for this PO');
    const anyArrived = await one('SELECT 1 FROM po_consignments WHERE po_id=$1 AND arrived', [id], db);
    if (po.ship_status !== 'Arrived' && !anyArrived) throw new HttpError(400, 'Clearance can start once the shipment (or a consignment) has arrived');
    const customs = await one(`SELECT id FROM users WHERE role='customs' AND active ORDER BY id LIMIT 1`, [], db);
    const row = await one(
      `INSERT INTO clearances (ref, po_id, assigned_to, created_by) VALUES ('pending-' || gen_random_uuid(), $1, $2, $3) RETURNING id`,
      [id, customs?.id ?? null, req.user!.id],
      db,
    );
    const ref = `CLR-${new Date().getFullYear()}-${String(row.id).padStart(4, '0')}`;
    await db.query('UPDATE clearances SET ref=$1 WHERE id=$2', [ref, row.id]);
    await createActivities(db, 'IMPORT', { clearanceId: row.id });
    await audit(db, req.user!.id, 'create', 'clearance', ref, { po: po.po_number });
    return { id: row.id, ref };
  });
  res.status(201).json(clr);
});
