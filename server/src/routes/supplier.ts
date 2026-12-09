import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { audit, one, query, tx } from '../db.js';
import { HttpError } from '../errors.js';
import { notifyLogistics } from '../followup.js';
import { isAllowedMime, saveFile } from '../storage.js';

/** All attachments on one shipment notification together may not exceed this. */
export const SUPPLIER_TOTAL_MB = 5;
const TOTAL_BYTES = SUPPLIER_TOTAL_MB * 1024 * 1024;
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;
export const SUPPLIER_DOC_TYPES = ['Bill of Lading / AWB', 'Commercial Invoice', 'Packing List', 'Certificate of Origin', 'Other'] as const;
const supplierUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: TOTAL_BYTES, files: 1 } });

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

const filesOf = (noticeId: number) => query(
  `SELECT s.id, s.doc_type, f.original_name, f.size_bytes, s.created_at FROM supplier_notice_files s JOIN files f ON f.id = s.file_id
   WHERE s.notice_id = $1 ORDER BY s.id`, [noticeId]);

const isOpen = (n: any) => ['Awaiting Supplier', 'Correction Requested'].includes(n.status) && new Date(n.expires_at) >= new Date();

const view = async (n: any) => {
  const files = await filesOf(n.id);
  const used = files.reduce((t: number, f: any) => t + f.size_bytes, 0);
  return {
  files, max_total_mb: SUPPLIER_TOTAL_MB, max_total_bytes: TOTAL_BYTES, used_bytes: used, doc_types: SUPPLIER_DOC_TYPES,
  po_number: n.po_number, vendor: n.vendor, incoterms: n.incoterms, consignment_seq: n.consignment_seq, consignment_total: n.consignment_total,
  status: n.status, expired: new Date(n.expires_at) < new Date(), expires_at: n.expires_at, review_note: n.status === 'Correction Requested' ? n.review_note : '',
  ship_date: n.ship_date, bl_awb: n.bl_awb, etd: n.etd, eta: n.eta, vessel: n.vessel, mode: n.mode, supplier_note: n.supplier_note, submitted_at: n.submitted_at,
  };
};

supplierRouter.get('/:token', async (req, res) => {
  res.json(await view(await load(req.params.token)));
});

/** Attach one file (PDF, image, Word or Excel) while the link is open. All files together: max 5 MB. */
supplierRouter.post('/:token/files', (req, res, next) => {
  supplierUpload.single('file')(req, res, (err: any) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, `Attachments can total ${SUPPLIER_TOTAL_MB} MB at most, and this file alone is larger`));
    next(err);
  });
}, async (req, res) => {
  const n = await load(req.params.token as string);
  if (!isOpen(n)) throw new HttpError(409, 'This link is no longer accepting changes');
  const docType = String(req.body?.doc_type ?? '');
  if (!(SUPPLIER_DOC_TYPES as readonly string[]).includes(docType)) throw new HttpError(400, 'Choose the document type');
  if (!req.file) throw new HttpError(400, 'Choose a file to attach');
  if (req.file.size === 0) throw new HttpError(400, 'The file is empty');
  if (!isAllowedMime(req.file.mimetype)) throw new HttpError(400, 'Attach a PDF, image (JPG/PNG), Word or Excel file');
  await tx(async (db) => {
    // Lock the notice so two uploads at once cannot both slip under the total.
    await db.query('SELECT id FROM supplier_notifications WHERE id = $1 FOR UPDATE', [n.id]);
    const { used } = (await one(
      'SELECT COALESCE(sum(f.size_bytes),0)::int AS used FROM supplier_notice_files s JOIN files f ON f.id = s.file_id WHERE s.notice_id = $1', [n.id], db))!;
    if (used + req.file!.size > TOTAL_BYTES) {
      throw new HttpError(413, `Attachments can total ${SUPPLIER_TOTAL_MB} MB at most. ${mb(Math.max(0, TOTAL_BYTES - used))} is left and this file is ${mb(req.file!.size)}.`);
    }
    const file = await saveFile(req.file!, null, db);
    await db.query('INSERT INTO supplier_notice_files (notice_id, file_id, doc_type) VALUES ($1,$2,$3)', [n.id, file.id, docType]);
    await audit(db, null, 'supplier_attached_file', 'purchase_order', n.po_number, { notice: n.id, doc_type: docType, name: req.file!.originalname });
  });
  res.status(201).json(await view(await load(req.params.token as string)));
});

supplierRouter.delete('/:token/files/:fid', async (req, res) => {
  const n = await load(req.params.token);
  if (!isOpen(n)) throw new HttpError(409, 'This link is no longer accepting changes');
  await tx(async (db) => {
    const row = await one('DELETE FROM supplier_notice_files WHERE id = $1 AND notice_id = $2 RETURNING doc_type', [Number(req.params.fid), n.id], db);
    if (!row) throw new HttpError(404, 'File not found');
    await audit(db, null, 'supplier_removed_file', 'purchase_order', n.po_number, { notice: n.id, doc_type: row.doc_type });
  });
  res.json(await view(await load(req.params.token)));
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
    const { files } = (await one('SELECT count(*)::int AS files FROM supplier_notice_files WHERE notice_id = $1', [n.id], db))!;
    await notifyLogistics(db, n.po_id, `Supplier shipment notice: ${what}`,
      `${n.vendor} submitted BL/AWB ${b.bl_awb}, ${b.vessel}, ETD ${b.etd}, ETA ${b.eta}${files ? `, ${files} file${files === 1 ? '' : 's'} attached` : ''}. Review and confirm.`, `/pos/${n.po_id}`);
    await audit(db, null, 'supplier_submitted', 'purchase_order', n.po_number, { notice: n.id, bl_awb: b.bl_awb });
  });
  res.json(await view(await load(req.params.token)));
});
