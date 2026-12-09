import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, query, tx, type Db } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { isAllowedMime, saveFile } from '../storage.js';
import { upload } from '../upload.js';
import { ACTIVITY_SELECT, createActivities, postCosts } from '../workflow.js';
import { exportFollowupsFor } from '../exportFollowup.js';

export const sosRouter = Router();

const SO_LIST = `SELECT s.*, (s.ship_date - CURRENT_DATE) AS days_left,
    (SELECT count(*) FROM so_consignments c WHERE c.so_id = s.id) AS consignment_count,
    (SELECT count(*) FROM so_consignments c WHERE c.so_id = s.id AND c.shipped) AS shipped_count,
    (SELECT count(*) FROM activities a WHERE a.so_id = s.id) AS total_steps,
    (SELECT count(*) FROM activities a WHERE a.so_id = s.id AND a.status <> 'pending') AS closed_steps,
    (SELECT COALESCE(sum(amount),0) FROM activities a WHERE a.so_id = s.id AND a.status = 'done') AS total_cost
  FROM sales_orders s`;

sosRouter.get('/', async (req, res) => {
  const f = String(req.query.filter ?? 'all');
  const q = String(req.query.q ?? '').trim();
  const where: string[] = [];
  const params: unknown[] = [];
  if (f === 'partial') where.push('s.is_partial');
  if (f === 'active') where.push(`s.doc_status <> 'Completed'`);
  if (f === 'with-activities') where.push('EXISTS (SELECT 1 FROM activities a WHERE a.so_id = s.id)');
  if (q) {
    params.push(`%${q}%`);
    where.push('(s.so_number ILIKE $1 OR s.customer ILIKE $1 OR s.project_code ILIKE $1 OR s.destination ILIKE $1)');
  }
  const rows = await query(`${SO_LIST} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY s.ship_date NULLS LAST, s.id DESC`, params);
  const fu = await exportFollowupsFor(rows);
  for (const r of rows) {
    const x = fu.get(r.id)!;
    r.followup = { label: x.label, tone: x.tone, state: x.state, needs_action: x.needs_action, preship: x.preship, workflow: x.workflow };
  }
  res.json(rows);
});

/** Export activity sets: one per whole SO, or one per consignment of a partial SO. */
sosRouter.get('/export-units', async (_req, res) => {
  res.json(await query(`
    SELECT s.id AS so_id, s.so_number, s.customer, s.destination, s.project_code, s.ship_date, (s.ship_date - CURRENT_DATE) AS days_left,
      a.so_consignment_id AS consignment_id, sc.seq AS consignment_seq, (SELECT count(*) FROM so_consignments x WHERE x.so_id = s.id)::int AS consignment_total,
      COALESCE(sc.doc_status, s.doc_status) AS doc_status, count(*)::int AS total_steps,
      count(*) FILTER (WHERE a.status <> 'pending')::int AS closed_steps, COALESCE(sum(a.amount) FILTER (WHERE a.status = 'done'), 0)::float AS total_cost
    FROM activities a JOIN sales_orders s ON s.id = a.so_id LEFT JOIN so_consignments sc ON sc.id = a.so_consignment_id
    GROUP BY s.id, a.so_consignment_id, sc.seq, sc.doc_status
    ORDER BY (COALESCE(sc.doc_status, s.doc_status) = 'Completed'), s.ship_date NULLS LAST, s.so_number, sc.seq NULLS FIRST`));
});

export async function loadSO(id: number) {
  const so = await one(`${SO_LIST} WHERE s.id = $1`, [id]);
  if (!so) throw notFound('Sales order');
  so.consignments = await query('SELECT * FROM so_consignments WHERE so_id = $1 ORDER BY seq', [id]);
  so.activities = await query(`${ACTIVITY_SELECT} WHERE a.so_id = $1 ORDER BY a.seq`, [id]);
  so.documents = await query(
    `SELECT d.id, d.doc_type, d.created_at, f.id AS file_id, f.original_name FROM documents d JOIN files f ON f.id = d.file_id
     WHERE d.so_id = $1 ORDER BY d.created_at`,
    [id],
  );
  so.followup = (await exportFollowupsFor([so])).get(so.id);
  so.logistics_officer_name = so.logistics_officer_id ? (await one('SELECT name FROM users WHERE id = $1', [so.logistics_officer_id]))?.name : null;
  so.bookings = await query(
    `SELECT b.*, f.name AS forwarder_name, f.contact_name, f.email AS forwarder_email, sc.seq AS consignment_seq, u.name AS requested_by_name
     FROM freight_bookings b JOIN freight_forwarders f ON f.id = b.forwarder_id LEFT JOIN so_consignments sc ON sc.id = b.so_consignment_id
     LEFT JOIN users u ON u.id = b.requested_by WHERE b.so_id = $1 ORDER BY b.id DESC`, [id]);
  so.customer_links = await query(
    `SELECT l.*, sc.seq AS consignment_seq FROM customer_links l LEFT JOIN so_consignments sc ON sc.id = l.so_consignment_id WHERE l.so_id = $1 ORDER BY l.id DESC`, [id]);
  const lfiles = await query(`SELECT c.link_id, c.doc_type, f.id AS file_id, f.original_name, f.size_bytes FROM customer_link_files c JOIN files f ON f.id = c.file_id
     JOIN customer_links l ON l.id = c.link_id WHERE l.so_id = $1 ORDER BY c.id`, [id]);
  for (const l of so.customer_links) l.files = lfiles.filter((f) => f.link_id === l.id);
  so.rfqs = await query(
    `SELECT r.*, sc.seq AS consignment_seq, f.original_name AS packing_name, u.name AS created_by_name FROM freight_rfqs r
     LEFT JOIN so_consignments sc ON sc.id = r.so_consignment_id LEFT JOIN files f ON f.id = r.packing_list_file_id LEFT JOIN users u ON u.id = r.created_by
     WHERE r.so_id = $1 ORDER BY r.id DESC`, [id]);
  const recips = await query(`SELECT x.*, f.name, f.contact_name, f.email FROM freight_rfq_recipients x JOIN freight_forwarders f ON f.id = x.forwarder_id
     JOIN freight_rfqs r ON r.id = x.rfq_id WHERE r.so_id = $1 ORDER BY f.name`, [id]);
  for (const r of so.rfqs) r.recipients = recips.filter((x) => x.rfq_id === r.id);
  so.messages = await query(
    `SELECT m.*, u.name AS sent_by_name FROM outbound_messages m LEFT JOIN users u ON u.id = m.sent_by WHERE m.so_id = $1 ORDER BY m.created_at DESC, m.id DESC`, [id]);
  const last = (k: 'booking_id' | 'customer_link_id', ref: number) => so.messages.find((m: any) => m[k] === ref && m.status !== 'failed') ?? null;
  for (const b of so.bookings) b.last_message = last('booking_id', b.id);
  for (const l of so.customer_links) l.last_message = last('customer_link_id', l.id);
  // The web reuses the import RFQ / booking screens, which key shipments by consignment_id.
  for (const x of [...so.bookings, ...so.rfqs, ...so.customer_links]) x.consignment_id = x.so_consignment_id;
  for (const r of so.rfqs) {
    const sent = so.messages.filter((m: any) => m.rfq_id === r.id && m.status !== 'failed');
    r.last_message = sent[0] ?? null;
    r.sent_count = new Set(sent.map((m: any) => m.to_addr)).size;
  }
  return so;
}

sosRouter.get('/:id', async (req, res) => {
  res.json(await loadSO(Number(req.params.id)));
});

const consSchema = z.object({
  boe: z.string().trim().default(''),
  carrier: z.string().trim().default(''),
  qty_pct: z.number().min(0).max(100).nullable().default(null),
  dispatch_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  weight: z.string().trim().default(''),
});

sosRouter.post('/:id/consignments', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = consSchema.parse(req.body);
  await tx(async (db) => {
    if (!(await one('SELECT id FROM sales_orders WHERE id=$1 FOR UPDATE', [id], db))) throw notFound('Sales order');
    const { next } = (await one('SELECT COALESCE(max(seq),0)+1 AS next FROM so_consignments WHERE so_id=$1', [id], db))!;
    await db.query('INSERT INTO so_consignments (so_id, seq, boe, carrier, qty_pct, dispatch_date, weight) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      id, next, b.boe, b.carrier, b.qty_pct, b.dispatch_date, b.weight,
    ]);
    await db.query('UPDATE sales_orders SET is_partial=TRUE, updated_at=now() WHERE id=$1', [id]);
    await audit(db, req.user!.id, 'add_consignment', 'sales_order', id, b);
  });
  res.status(201).json(await loadSO(id));
});

// No defaults here: a field left out of a PATCH keeps its stored value.
const consPatch = z.object({
  boe: z.string().trim().optional(),
  carrier: z.string().trim().optional(),
  qty_pct: z.number().min(0).max(100).nullable().optional(),
  dispatch_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  weight: z.string().trim().optional(),
  shipped: z.boolean().optional(),
});

sosRouter.patch('/:id/consignments/:cid', requirePermission('shipment:update'), async (req, res) => {
  const id = Number(req.params.id);
  const b = consPatch.parse(req.body);
  await tx(async (db) => {
    const c = await one('SELECT * FROM so_consignments WHERE id=$1 AND so_id=$2 FOR UPDATE', [Number(req.params.cid), id], db);
    if (!c) throw notFound('Consignment');
    const shipped = b.shipped ?? c.shipped;
    await db.query(
      `UPDATE so_consignments SET boe=$1, carrier=$2, qty_pct=$3, dispatch_date=$4, weight=$5, shipped=$6,
         shipped_at = CASE WHEN $6 AND NOT shipped THEN now() WHEN NOT $6 THEN NULL ELSE shipped_at END WHERE id=$7`,
      [b.boe ?? c.boe, b.carrier ?? c.carrier, b.qty_pct !== undefined ? b.qty_pct : c.qty_pct,
        b.dispatch_date !== undefined ? b.dispatch_date : c.dispatch_date, b.weight ?? c.weight, shipped, c.id],
    );
    await audit(db, req.user!.id, 'update_consignment', 'sales_order', id, { seq: c.seq, ...b });
  });
  res.json(await loadSO(id));
});

sosRouter.post('/:id/documents', requirePermission('documents:upload'), upload.single('file'), async (req, res) => {
  const id = Number(req.params.id);
  const doc_type = z.string().trim().min(1).parse(req.body?.doc_type);
  if (!req.file) throw new HttpError(400, 'Choose a file to upload');
  if (!isAllowedMime(req.file.mimetype)) throw new HttpError(400, 'Upload a PDF, image, Word or Excel file');
  if (!(await one('SELECT id FROM sales_orders WHERE id=$1', [id]))) throw notFound('Sales order');
  await tx(async (db) => {
    const file = await saveFile(req.file!, req.user!.id, db);
    await db.query('INSERT INTO documents (so_id, doc_type, file_id) VALUES ($1,$2,$3)', [id, doc_type, file.id]);
    await audit(db, req.user!.id, 'upload_document', 'sales_order', id, { doc_type });
  });
  res.status(201).json(await loadSO(id));
});

/** Each consignment of a partial SO runs its own export steps (like one clearance per import consignment); otherwise the whole SO does. */
async function exportUnit(db: Db, so: any, consId: number | null | undefined) {
  const cons = await query('SELECT * FROM so_consignments WHERE so_id = $1 ORDER BY seq', [so.id], db);
  if (so.is_partial && cons.length) {
    if (!consId) throw new HttpError(400, 'This SO ships in consignments: choose the consignment');
    const c = cons.find((x: any) => x.id === consId);
    if (!c) throw notFound('Consignment');
    return { cons: c, all: cons, label: `${so.so_number} consignment ${c.seq}`, ref: `${so.so_number}/C${c.seq}` };
  }
  if (consId) throw new HttpError(400, 'This SO ships in full: its export steps cover the whole SO');
  return { cons: null, all: cons, label: so.so_number, ref: so.so_number };
}

/** SO status from its consignments: Partially Completed while only some are done. */
async function rollupSO(db: Db, soId: number, userId: number) {
  const cons = await query('SELECT doc_status FROM so_consignments WHERE so_id = $1', [soId], db);
  const done = cons.filter((c: any) => c.doc_status === 'Completed').length;
  const status = done === cons.length ? 'Completed' : done > 0 ? 'Partially Completed' : 'In Progress';
  await db.query(`UPDATE sales_orders SET doc_status=$1, completed_by = CASE WHEN $1 = 'Completed' THEN $2::int END,
    completed_at = CASE WHEN $1 = 'Completed' THEN now() END, updated_at=now() WHERE id=$3`, [status, userId, soId]);
  return status;
}

const unitBody = z.object({ consignment_id: z.number().int().nullable().optional() });

/** "Start export activities": creates the configured export steps for the whole SO or one consignment. */
sosRouter.post('/:id/activities', requirePermission('export:record'), async (req, res) => {
  const id = Number(req.params.id);
  const { consignment_id } = unitBody.parse(req.body ?? {});
  await tx(async (db) => {
    const so = await one('SELECT * FROM sales_orders WHERE id=$1 FOR UPDATE', [id], db);
    if (!so) throw notFound('Sales order');
    const u = await exportUnit(db, so, consignment_id);
    if (await one('SELECT 1 FROM activities WHERE so_id=$1 AND so_consignment_id IS NOT DISTINCT FROM $2', [id, u.cons?.id ?? null], db)) {
      throw new HttpError(409, `Export activities are already started for ${u.label}`);
    }
    await createActivities(db, 'EXPORT', { soId: id, soConsignmentId: u.cons?.id ?? null });
    if (u.cons) await db.query(`UPDATE so_consignments SET doc_status='In Progress' WHERE id=$1`, [u.cons.id]);
    await db.query(`UPDATE sales_orders SET doc_status = CASE WHEN doc_status = 'Not Started' THEN 'In Progress' ELSE doc_status END, updated_at=now() WHERE id=$1`, [id]);
    await audit(db, req.user!.id, 'start_export', 'sales_order', so.so_number, { consignment: u.cons?.seq ?? null });
  });
  res.status(201).json(await loadSO(id));
});

/** "Complete export": every step Done or N/A, then costs are posted to the SO's project code, per consignment or whole SO. */
sosRouter.post('/:id/complete', requirePermission('export:complete'), async (req, res) => {
  const id = Number(req.params.id);
  const { consignment_id } = unitBody.parse(req.body ?? {});
  const out = await tx(async (db) => {
    const so = await one('SELECT * FROM sales_orders WHERE id=$1 FOR UPDATE', [id], db);
    if (!so) throw notFound('Sales order');
    const u = await exportUnit(db, so, consignment_id);
    if ((u.cons ? u.cons.doc_status : so.doc_status) === 'Completed') throw new HttpError(409, `${u.label} is already completed`);
    if (!(await one('SELECT 1 FROM activities WHERE so_id=$1 AND so_consignment_id IS NOT DISTINCT FROM $2', [id, u.cons?.id ?? null], db))) {
      throw new HttpError(400, 'Start the export activities first');
    }
    const total = await postCosts(db, { direction: 'EXPORT', projectCode: so.project_code, sourceRef: u.ref, orderNumber: so.so_number, soId: id, soConsignmentId: u.cons?.id ?? null, userId: req.user!.id });
    let status = 'Completed';
    if (u.cons) {
      await db.query(`UPDATE so_consignments SET doc_status='Completed', completed_by=$1, completed_at=now() WHERE id=$2`, [req.user!.id, u.cons.id]);
      status = await rollupSO(db, id, req.user!.id);
    } else {
      await db.query(`UPDATE sales_orders SET doc_status='Completed', completed_by=$1, completed_at=now(), updated_at=now() WHERE id=$2`, [req.user!.id, id]);
    }
    return { so_number: so.so_number, ref: u.ref, consignment: u.cons?.seq ?? null, project_code: so.project_code, total, so_status: status };
  });
  res.json(out);
});
