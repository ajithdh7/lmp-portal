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

const FI_LIST = `SELECT f.*, (f.eta - CURRENT_DATE) AS days_to_eta, u.name AS created_by_name,
    c.id AS clearance_id, c.ref AS clearance_ref, COALESCE(c.status, 'Not Started') AS clearance_status,
    (SELECT count(*) FROM documents d WHERE d.fi_id = f.id)::int AS doc_count,
    (SELECT count(*) FROM activities a WHERE a.clearance_id = c.id)::int AS total_steps,
    (SELECT count(*) FROM activities a WHERE a.clearance_id = c.id AND a.status <> 'pending')::int AS closed_steps,
    (SELECT COALESCE(sum(a.amount), 0) FROM activities a WHERE a.clearance_id = c.id AND a.status = 'done')::float AS total_cost
  FROM free_issues f LEFT JOIN clearances c ON c.fi_id = f.id LEFT JOIN users u ON u.id = f.created_by`;

freeIssuesRouter.get('/', async (req, res) => {
  const f = String(req.query.filter ?? 'all');
  const q = String(req.query.q ?? '').trim();
  const where: string[] = [];
  const params: unknown[] = [];
  if (f === 'open') where.push(`COALESCE(c.status, '') <> 'Cleared'`);
  if (f === 'arrived') where.push(`f.ship_status = 'Arrived' AND c.id IS NULL`);
  if (q) {
    params.push(`%${q}%`);
    where.push('(f.fi_number ILIKE $1 OR f.customer ILIKE $1 OR f.project_code ILIKE $1 OR f.invoice_ref ILIKE $1 OR f.pl_ref ILIKE $1 OR f.agent_name ILIKE $1 OR f.ref ILIKE $1)');
  }
  res.json(await query(`${FI_LIST} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY f.created_at DESC, f.id DESC`, params));
});

export async function loadFI(id: number) {
  const fi = await one(`${FI_LIST} WHERE f.id = $1`, [id]);
  if (!fi) throw notFound('Free issue line');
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
    const cur = await one('SELECT f.*, c.status AS clr_status, c.id AS clr_id FROM free_issues f LEFT JOIN clearances c ON c.fi_id = f.id WHERE f.id=$1 FOR UPDATE OF f', [id], db);
    if (!cur) throw notFound('Free issue line');
    if (cur.clr_status === 'Cleared') throw new HttpError(409, 'This line is cleared and its costs are posted; it can no longer be changed');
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
  const cleared = await one(`SELECT 1 FROM clearances WHERE fi_id=$1 AND status='Cleared'`, [id]);
  if (cleared) throw new HttpError(409, 'This line is cleared; its documents are locked');
  const row = await one('DELETE FROM documents WHERE id=$1 AND fi_id=$2 RETURNING id', [Number(req.params.did), id]);
  if (!row) throw notFound('Document');
  res.json(await loadFI(id));
});

/** "Convert to clearance": same import steps, reference and cost posting as a PO clearance. */
freeIssuesRouter.post('/:id/clearance', requirePermission('clearance:create'), async (req, res) => {
  const id = Number(req.params.id);
  const out = await tx(async (db) => {
    const fi = await one('SELECT * FROM free_issues WHERE id=$1 FOR UPDATE', [id], db);
    if (!fi) throw notFound('Free issue line');
    if (await one('SELECT 1 FROM clearances WHERE fi_id=$1', [id], db)) throw new HttpError(409, 'A clearance already exists for this line');
    if (fi.ship_status !== 'Arrived') throw new HttpError(400, 'Clearance can start once the material has arrived');
    const customs = await one(`SELECT id FROM users WHERE role='customs' AND active ORDER BY id LIMIT 1`, [], db);
    const row = await one(`INSERT INTO clearances (ref, fi_id, assigned_to, created_by) VALUES ('pending-' || gen_random_uuid(), $1, $2, $3) RETURNING id`,
      [id, customs?.id ?? null, req.user!.id], db);
    const ref = `CLR-${new Date().getFullYear()}-${String(row!.id).padStart(4, '0')}`;
    await db.query('UPDATE clearances SET ref=$1 WHERE id=$2', [ref, row!.id]);
    await createActivities(db, 'IMPORT', { clearanceId: row!.id });
    await audit(db, req.user!.id, 'create', 'clearance', ref, { free_issue: fi.fi_number });
    return { id: row!.id, ref };
  });
  res.status(201).json(out);
});
