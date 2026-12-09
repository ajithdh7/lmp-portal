import { Router } from 'express';
import { z } from 'zod';
import { audit, one, tx } from '../db.js';
import { HttpError } from '../errors.js';
import { can } from '../permissions.js';
import { isAllowedMime, saveFile } from '../storage.js';
import { upload } from '../upload.js';
import { ACTIVITY_SELECT, lockedCheck } from '../workflow.js';

export const activitiesRouter = Router();

// Multipart form: status, reference, amount, paid_on, payment_account_id, and an optional `receipt` file.
const schema = z.object({
  status: z.enum(['pending', 'done', 'na']),
  reference: z.string().trim().default(''),
  amount: z
    .union([z.string(), z.number()])
    .optional()
    .transform((v) => (v === undefined || v === '' ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0), 'Amount must be a positive number'),
  paid_on: z
    .string()
    .optional()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Date must be YYYY-MM-DD'),
  payment_account_id: z
    .union([z.string(), z.number()])
    .optional()
    .transform((v) => (v === undefined || v === '' ? undefined : Number(v))),
});

activitiesRouter.patch('/:id', upload.single('receipt'), async (req, res) => {
  const id = Number(req.params.id);
  const b = schema.parse(req.body);
  if (b.status === 'done' && !b.reference) throw new HttpError(400, 'Enter a reference number to mark this step done');
  if (req.file && !isAllowedMime(req.file.mimetype)) throw new HttpError(400, 'Receipts must be a PDF, image, Word or Excel file');

  const updated = await tx(async (db) => {
    const act = await lockedCheck(db, id);
    const perm = act.clearance_id ? 'clearance:record' : 'export:record';
    if (!can(req.user!.role, perm)) throw new HttpError(403, 'Your role is not allowed to record these activities');
    const fileId = req.file ? (await saveFile(req.file, req.user!.id, db)).id : null;
    await db.query(
      `UPDATE activities SET status=$1, reference=$2, amount=$3, paid_on=$4,
         payment_account_id = COALESCE($5, payment_account_id),
         receipt_file_id = COALESCE($6, receipt_file_id), updated_by=$7, updated_at=now() WHERE id=$8`,
      [b.status, b.status === 'na' ? '' : b.reference, b.status === 'na' ? null : b.amount, b.status === 'na' ? null : b.paid_on,
        b.payment_account_id ?? null, fileId, req.user!.id, id],
    );
    if (act.so_id) await db.query(`UPDATE sales_orders SET doc_status='In Progress', updated_at=now() WHERE id=$1 AND doc_status='Not Started'`, [act.so_id]);
    if (act.so_consignment_id) await db.query(`UPDATE so_consignments SET doc_status='In Progress' WHERE id=$1 AND doc_status='Not Started'`, [act.so_consignment_id]);
    await audit(db, req.user!.id, 'record_activity', 'activity', id, { ...b, receipt: req.file?.originalname });
    return one(`${ACTIVITY_SELECT} WHERE a.id = $1`, [id], db);
  });
  res.json(updated);
});
