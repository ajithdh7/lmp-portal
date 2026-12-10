import type pg from 'pg';
import { audit, one, query } from './db.js';
import { HttpError } from './errors.js';

/** Creates the ordered steps for a clearance (IMPORT) or an export SO (EXPORT) from the activity templates. */
export async function createActivities(db: pg.PoolClient, kind: 'IMPORT' | 'EXPORT', owner: { clearanceId?: number; soId?: number; soConsignmentId?: number | null }) {
  const templates = await query('SELECT seq, name, payment_account_id FROM activity_templates WHERE kind = $1 ORDER BY seq', [kind], db);
  if (templates.length === 0) throw new HttpError(400, `No ${kind.toLowerCase()} activity steps are configured in Settings`);
  for (const t of templates) {
    await db.query('INSERT INTO activities (clearance_id, so_id, so_consignment_id, seq, name, payment_account_id) VALUES ($1,$2,$3,$4,$5,$6)', [
      owner.clearanceId ?? null, owner.soId ?? null, owner.soConsignmentId ?? null, t.seq, t.name, t.payment_account_id,
    ]);
  }
}

export const ACTIVITY_SELECT = `SELECT a.*, pa.name AS account_name, f.original_name AS receipt_name, u.name AS updated_by_name
  FROM activities a
  LEFT JOIN payment_accounts pa ON pa.id = a.payment_account_id
  LEFT JOIN files f ON f.id = a.receipt_file_id
  LEFT JOIN users u ON u.id = a.updated_by`;

/**
 * Posts every completed activity with an amount to the project's cost ledger.
 * Called when a clearance is marked Cleared or an export is Completed; all steps must be Done or N/A.
 */
export async function postCosts(
  db: pg.PoolClient,
  opts: { direction: 'IMPORT' | 'EXPORT'; projectCode: string; sourceRef: string; orderNumber: string; clearanceId?: number; soId?: number; soConsignmentId?: number | null; userId: number },
) {
  const acts = await query(
    opts.clearanceId
      ? 'SELECT id, name, status, amount, payment_account_id FROM activities WHERE clearance_id = $1 ORDER BY seq'
      : 'SELECT id, name, status, amount, payment_account_id FROM activities WHERE so_id = $1 AND so_consignment_id IS NOT DISTINCT FROM $2 ORDER BY seq',
    opts.clearanceId ? [opts.clearanceId] : [opts.soId, opts.soConsignmentId ?? null],
    db,
  );
  const open = acts.filter((a) => a.status === 'pending');
  if (open.length) throw new HttpError(400, `Finish or mark N/A first: ${open.map((a) => a.name).join(', ')}`);
  if (!opts.projectCode) throw new HttpError(400, 'This order has no project code, so costs cannot be posted. Add one first.');
  let total = 0;
  for (const a of acts) {
    if (a.status !== 'done' || !a.amount) continue;
    await db.query(
      `INSERT INTO cost_postings (project_code, direction, source_ref, order_number, activity_id, activity_name, payment_account_id, amount, posted_by, free_issue)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, COALESCE((SELECT c.fi_id IS NOT NULL FROM clearances c WHERE c.id = $10), FALSE))`,
      [opts.projectCode, opts.direction, opts.sourceRef, opts.orderNumber, a.id, a.name, a.payment_account_id, a.amount, opts.userId, opts.clearanceId ?? null],
    );
    total += a.amount;
  }
  await audit(db, opts.userId, 'post_costs', opts.direction === 'IMPORT' ? 'clearance' : 'sales_order', opts.sourceRef, { total, projectCode: opts.projectCode });
  return total;
}

export async function lockedCheck(db: pg.PoolClient, activityId: number) {
  const row = await one(
    `SELECT a.id, a.clearance_id, a.so_id, a.so_consignment_id, c.status AS clr_status,
       CASE WHEN a.so_consignment_id IS NULL THEN s.doc_status ELSE sc.doc_status END AS doc_status
     FROM activities a LEFT JOIN clearances c ON c.id = a.clearance_id LEFT JOIN sales_orders s ON s.id = a.so_id
     LEFT JOIN so_consignments sc ON sc.id = a.so_consignment_id
     WHERE a.id = $1 FOR UPDATE OF a`,
    [activityId],
    db,
  );
  if (!row) throw new HttpError(404, 'Activity not found');
  if (row.clr_status === 'Cleared' || row.doc_status === 'Completed') {
    throw new HttpError(409, 'This record is closed and its costs are posted; it can no longer be changed');
  }
  return row as { id: number; clearance_id: number | null; so_id: number | null; so_consignment_id: number | null };
}
