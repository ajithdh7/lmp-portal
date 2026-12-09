import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { audit, one, query, tx } from '../db.js';
import { HttpError } from '../errors.js';
import { exportRuleFor, notifyExportLogistics } from '../exportFollowup.js';
import { isAllowedMime, saveFile } from '../storage.js';
import { SUPPLIER_TOTAL_MB } from './supplier.js';

/** Public customer portal for buyer-arranged freight (EXW/FCA/FAS/FOB). The unguessable token is the credential; it expires and can be revoked. */
export const customerRouter = Router();
const TOTAL_BYTES = SUPPLIER_TOTAL_MB * 1024 * 1024;
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;
export const CUSTOMER_DOC_TYPES = ['Booking Confirmation', 'Shipping Instructions', 'Delivery / Collection Order', 'Other'] as const;
const up = multer({ storage: multer.memoryStorage(), limits: { fileSize: TOTAL_BYTES, files: 1 } });

async function load(token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new HttpError(404, 'This link is not valid');
  const l = await one(`SELECT l.*, s.so_number, s.customer, s.incoterms, s.destination, sc.seq AS consignment_seq,
      (SELECT count(*) FROM so_consignments WHERE so_id = s.id)::int AS consignment_total
    FROM customer_links l JOIN sales_orders s ON s.id = l.so_id LEFT JOIN so_consignments sc ON sc.id = l.so_consignment_id WHERE l.token = $1`, [token]);
  if (!l || l.status === 'Revoked') throw new HttpError(404, 'This link is not valid or was withdrawn. Please contact Fabtech Engineering logistics.');
  return l;
}
const isOpen = (l: any) => ['Awaiting Customer', 'Correction Requested'].includes(l.status) && new Date(l.expires_at) >= new Date();
const filesOf = (id: number) => query(`SELECT c.id, c.doc_type, f.original_name, f.size_bytes, c.created_at FROM customer_link_files c JOIN files f ON f.id = c.file_id
  WHERE c.link_id = $1 ORDER BY c.id`, [id]);

async function view(l: any) {
  const files = await filesOf(l.id);
  const rule = exportRuleFor(l.incoterms);
  return {
    files, max_total_mb: SUPPLIER_TOTAL_MB, max_total_bytes: TOTAL_BYTES, used_bytes: files.reduce((t: number, f: any) => t + f.size_bytes, 0), doc_types: CUSTOMER_DOC_TYPES,
    so_number: l.so_number, customer: l.customer, incoterms: l.incoterms, destination: l.destination, consignment_seq: l.consignment_seq, consignment_total: l.consignment_total,
    collection: !!rule?.codes.includes('EXW'), rule_label: rule?.label ?? l.incoterms,
    status: l.status, expired: new Date(l.expires_at) < new Date(), expires_at: l.expires_at, review_note: l.status === 'Correction Requested' ? l.review_note : '',
    forwarder_name: l.forwarder_name, forwarder_contact: l.forwarder_contact, booking_ref: l.booking_ref, mode: l.mode, vessel: l.vessel,
    collection_date: l.collection_date, cutoff_date: l.cutoff_date, etd: l.etd, eta: l.eta, customer_note: l.customer_note, submitted_at: l.submitted_at,
  };
}

customerRouter.get('/:token', async (req, res) => { res.json(await view(await load(req.params.token))); });

customerRouter.post('/:token/files', (req, res, next) => {
  up.single('file')(req, res, (err: any) => next(err?.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, `Attachments can total ${SUPPLIER_TOTAL_MB} MB at most, and this file alone is larger`) : err));
}, async (req, res) => {
  const l = await load(req.params.token as string);
  if (!isOpen(l)) throw new HttpError(409, 'This link is no longer accepting changes');
  const docType = String(req.body?.doc_type ?? '');
  if (!(CUSTOMER_DOC_TYPES as readonly string[]).includes(docType)) throw new HttpError(400, 'Choose the document type');
  if (!req.file || req.file.size === 0) throw new HttpError(400, 'Choose a file to attach');
  if (!isAllowedMime(req.file.mimetype)) throw new HttpError(400, 'Attach a PDF, image (JPG/PNG), Word or Excel file');
  await tx(async (db) => {
    await db.query('SELECT id FROM customer_links WHERE id = $1 FOR UPDATE', [l.id]);
    const { used } = (await one('SELECT COALESCE(sum(f.size_bytes),0)::int AS used FROM customer_link_files c JOIN files f ON f.id = c.file_id WHERE c.link_id = $1', [l.id], db))!;
    if (used + req.file!.size > TOTAL_BYTES) throw new HttpError(413, `Attachments can total ${SUPPLIER_TOTAL_MB} MB at most. ${mb(Math.max(0, TOTAL_BYTES - used))} is left and this file is ${mb(req.file!.size)}.`);
    const file = await saveFile(req.file!, null, db);
    await db.query('INSERT INTO customer_link_files (link_id, file_id, doc_type) VALUES ($1,$2,$3)', [l.id, file.id, docType]);
    await audit(db, null, 'customer_attached_file', 'sales_order', l.so_number, { link: l.id, doc_type: docType });
  });
  res.status(201).json(await view(await load(req.params.token as string)));
});

customerRouter.delete('/:token/files/:fid', async (req, res) => {
  const l = await load(req.params.token);
  if (!isOpen(l)) throw new HttpError(409, 'This link is no longer accepting changes');
  const row = await one('DELETE FROM customer_link_files WHERE id = $1 AND link_id = $2 RETURNING id', [Number(req.params.fid), l.id]);
  if (!row) throw new HttpError(404, 'File not found');
  res.json(await view(await load(req.params.token)));
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date');
const opt = z.preprocess((v) => (v === '' || v == null ? null : v), date.nullable());

customerRouter.post('/:token', async (req, res) => {
  const l = await load(req.params.token);
  const collection = !!exportRuleFor(l.incoterms)?.codes.includes('EXW');
  if (new Date(l.expires_at) < new Date()) throw new HttpError(410, 'This link has expired. Please ask Fabtech Engineering logistics for a new one.');
  if (!['Awaiting Customer', 'Correction Requested'].includes(l.status)) {
    throw new HttpError(409, l.status === 'Submitted' ? 'Thank you, these details were already submitted and are being reviewed.' : 'These details were already confirmed.');
  }
  const b = z.object({
    forwarder_name: z.string().trim().min(2, collection ? 'Enter who will collect (forwarder or transporter)' : "Enter your forwarder's name").max(120),
    forwarder_contact: z.string().trim().min(3, 'Enter a contact name, phone or email').max(200),
    booking_ref: collection ? z.string().trim().max(60).default('') : z.string().trim().min(2, 'Enter the booking reference').max(60),
    mode: z.enum(['Sea', 'Air', 'Road']),
    vessel: collection ? z.string().trim().max(80).default('') : z.string().trim().min(2, 'Enter the vessel or flight').max(80),
    collection_date: collection ? date : opt.default(null),
    cutoff_date: collection ? opt.default(null) : date,
    etd: collection ? opt.default(null) : date,
    eta: opt.default(null),
    customer_note: z.string().trim().max(1000).default(''),
  }).refine((x) => !x.etd || !x.eta || x.eta >= x.etd, { message: 'ETA must be on or after ETD', path: ['eta'] })
    .refine((x) => !x.etd || !x.cutoff_date || x.cutoff_date <= x.etd, { message: 'The cargo cut-off must be on or before ETD', path: ['cutoff_date'] })
    .parse(req.body);
  await tx(async (db) => {
    await db.query(`UPDATE customer_links SET status='Submitted', forwarder_name=$1, forwarder_contact=$2, booking_ref=$3, mode=$4, vessel=$5, collection_date=$6,
       cutoff_date=$7, etd=$8, eta=$9, customer_note=$10, submitted_at=now() WHERE id=$11`,
      [b.forwarder_name, b.forwarder_contact, b.booking_ref, b.mode, b.vessel, b.collection_date, b.cutoff_date, b.etd, b.eta, b.customer_note, l.id]);
    const what = l.consignment_seq ? `${l.so_number} consignment ${l.consignment_seq}` : l.so_number;
    await notifyExportLogistics(db, l.so_id, `Customer ${collection ? 'collection' : 'booking'} details: ${what}`,
      collection ? `${l.customer}: ${b.forwarder_name} will collect on ${b.collection_date}. Review and confirm.`
        : `${l.customer}: ${b.forwarder_name} booking ${b.booking_ref}, ${b.vessel}, cut-off ${b.cutoff_date}, ETD ${b.etd}. Review and confirm.`, `/sos/${l.so_id}`);
    await audit(db, null, 'customer_submitted', 'sales_order', l.so_number, { link: l.id, booking_ref: b.booking_ref });
  });
  res.json(await view(await load(req.params.token)));
});
