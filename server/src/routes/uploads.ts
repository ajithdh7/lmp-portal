import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, query, tx } from '../db.js';
import { HttpError } from '../errors.js';
import { classify, readRows, type ParsedDoc, type TradeClass } from '../sapParser.js';
import { upload } from '../upload.js';
import type pg from 'pg';

export const uploadsRouter = Router();

uploadsRouter.get('/', async (_req, res) => {
  res.json(await query(`SELECT u.*, us.name AS uploaded_by_name FROM uploads u
    LEFT JOIN users us ON us.id = u.uploaded_by ORDER BY u.uploaded_at DESC LIMIT 100`));
});

const TEMPLATES = {
  PO: [
    'DocNum,CardName,DocDate,DocDueDate,DocTotal,DocCur,Incoterms,Project,TaxCode,U_ConsNo,U_BL,U_Vessel,U_QtyPct,U_ConsETA,U_Weight',
    'PO-2025-2001,Siemens AG,2025-07-01,2025-08-10,142000,AED,CIF,PRJ-07,IMPVAT,1,MSCA-100001,MSC Allegria,60,2025-08-05,4200 kg',
    'PO-2025-2001,Siemens AG,2025-07-01,2025-08-10,142000,AED,CIF,PRJ-07,IMPVAT,2,MSCA-100002,MSC Bellini,40,2025-08-18,2800 kg',
    'PO-2025-2002,Bosch GmbH,2025-07-03,2025-08-18,87500,AED,FOB,PRJ-05,IMPVAT,,,,,,',
    'PO-2025-2003,Al Noor Trading,2025-07-04,2025-07-20,12000,AED,DAP,PRJ-02,STD5,,,,,,',
  ],
  SO: [
    'DocNum,CardName,DocDate,DocDueDate,DocTotal,DocCur,Incoterms,Project,TaxCode,Destination,U_ConsNo,U_BOE,U_Carrier,U_QtyPct,U_DispatchDate,U_Weight',
    'SO-2025-0601,Al Madina Corp,2025-07-01,2025-08-05,98000,AED,DAP,PRJ-06,EXPZERO,Saudi Arabia,1,,Agility,50,2025-08-01,3100 kg',
    'SO-2025-0601,Al Madina Corp,2025-07-01,2025-08-05,98000,AED,DAP,PRJ-06,EXPZERO,Saudi Arabia,2,,Agility,50,2025-08-05,3100 kg',
    'SO-2025-0602,Gulf Trading LLC,2025-07-02,2025-08-15,45000,AED,FOB,PRJ-04,EXPZERO,Kuwait,,,,,,',
  ],
};

uploadsRouter.get('/template/:type', (req, res) => {
  const type = req.params.type.toUpperCase() as 'PO' | 'SO';
  if (!TEMPLATES[type]) throw new HttpError(404, 'Unknown template');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="LMP_${type}_template.csv"`);
  res.send(TEMPLATES[type].join('\n') + '\n');
});

const body = z.object({ type: z.enum(['PO', 'SO']) });

uploadsRouter.post('/', requirePermission('upload:create'), upload.single('file'), async (req, res) => {
  const { type } = body.parse(req.body);
  if (!req.file) throw new HttpError(400, 'Choose a file to upload');
  let rows;
  try {
    rows = await readRows(req.file.buffer, req.file.originalname);
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
  const taxCodes = new Map<string, TradeClass>((await query('SELECT code, classification FROM tax_codes')).map((r) => [r.code, r.classification]));
  let parsed;
  try {
    parsed = classify(rows, taxCodes, type === 'PO' ? 'IMPORT' : 'EXPORT');
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }

  const result = await tx(async (db) => {
    const up = await one(
      `INSERT INTO uploads (file_name, file_type, uploaded_by, import_count, export_count, local_count, partial_count, skipped)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        req.file!.originalname, type, req.user!.id,
        type === 'PO' ? parsed.docs.length : 0,
        type === 'SO' ? parsed.docs.length : 0,
        parsed.local.length,
        parsed.docs.filter((d) => d.partial).length,
        JSON.stringify(parsed.skipped),
      ],
      db,
    );
    let created = 0;
    for (const doc of parsed.docs) {
      created += type === 'PO' ? await upsertPO(db, doc, up.id) : await upsertSO(db, doc, up.id);
    }
    await audit(db, req.user!.id, 'upload', 'upload', up.id, { file: req.file!.originalname, docs: parsed.docs.length });
    return { upload: up, created, updated: parsed.docs.length - created };
  });

  res.status(201).json({
    ...result,
    documents: parsed.docs.map((d) => ({ number: d.number, partner: d.partner, partial: d.partial, consignments: d.consignments.length })),
    local: parsed.local,
    skipped: parsed.skipped,
  });
});

/** Inserts or refreshes a PO from SAP. Shipment progress and clearance work already done are kept. Returns 1 if new. */
async function upsertPO(db: pg.PoolClient, d: ParsedDoc, uploadId: number) {
  const row = await one(
    `INSERT INTO purchase_orders (po_number, vendor, incoterms, value, currency, po_date, eta, project_code, tax_code, is_partial, ship_status, upload_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (po_number) DO UPDATE SET vendor=EXCLUDED.vendor, incoterms=EXCLUDED.incoterms, value=EXCLUDED.value,
       currency=EXCLUDED.currency, po_date=EXCLUDED.po_date, eta=EXCLUDED.eta, project_code=EXCLUDED.project_code,
       tax_code=EXCLUDED.tax_code, is_partial = purchase_orders.is_partial OR EXCLUDED.is_partial,
       ship_status = CASE WHEN EXCLUDED.is_partial AND purchase_orders.ship_status IN ('Pending','In Transit') THEN 'Partial' ELSE purchase_orders.ship_status END,
       upload_id=EXCLUDED.upload_id, updated_at=now()
     RETURNING id, (xmax = 0) AS inserted`,
    [d.number, d.partner, d.incoterms, d.value, d.currency, d.docDate, d.dueDate, d.projectCode, d.taxCode, d.partial,
      d.partial ? 'Partial' : 'Pending', uploadId],
    db,
  );
  for (const c of d.consignments) {
    await db.query(
      `INSERT INTO po_consignments (po_id, seq, bl_awb, vessel, qty_pct, eta, weight) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (po_id, seq) DO UPDATE SET bl_awb=EXCLUDED.bl_awb, vessel=EXCLUDED.vessel, qty_pct=EXCLUDED.qty_pct,
         eta=EXCLUDED.eta, weight=EXCLUDED.weight`,
      [row.id, c.seq, c.blAwb, c.vessel, c.qtyPct, c.date, c.weight],
    );
  }
  return row.inserted ? 1 : 0;
}

async function upsertSO(db: pg.PoolClient, d: ParsedDoc, uploadId: number) {
  const row = await one(
    `INSERT INTO sales_orders (so_number, customer, destination, incoterms, value, currency, ship_date, project_code, tax_code, is_partial, upload_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (so_number) DO UPDATE SET customer=EXCLUDED.customer, destination=EXCLUDED.destination, incoterms=EXCLUDED.incoterms,
       value=EXCLUDED.value, currency=EXCLUDED.currency, ship_date=EXCLUDED.ship_date, project_code=EXCLUDED.project_code,
       tax_code=EXCLUDED.tax_code, is_partial = sales_orders.is_partial OR EXCLUDED.is_partial, upload_id=EXCLUDED.upload_id, updated_at=now()
     RETURNING id, (xmax = 0) AS inserted`,
    [d.number, d.partner, d.destination, d.incoterms, d.value, d.currency, d.dueDate, d.projectCode, d.taxCode, d.partial, uploadId],
    db,
  );
  for (const c of d.consignments) {
    await db.query(
      `INSERT INTO so_consignments (so_id, seq, boe, carrier, qty_pct, dispatch_date, weight) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (so_id, seq) DO UPDATE SET boe=EXCLUDED.boe, carrier=EXCLUDED.carrier, qty_pct=EXCLUDED.qty_pct,
         dispatch_date=EXCLUDED.dispatch_date, weight=EXCLUDED.weight`,
      [row.id, c.seq, c.blAwb, c.vessel, c.qtyPct, c.date, c.weight],
    );
  }
  return row.inserted ? 1 : 0;
}
