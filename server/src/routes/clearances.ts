import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, pool, query, tx } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { ACTIVITY_SELECT, postCosts } from '../workflow.js';

export const clearancesRouter = Router();

const CLR_LIST = `SELECT c.*, p.po_number, p.vendor, p.project_code, p.incoterms, p.is_partial, p.id AS po_id,
    u.name AS assigned_to_name,
    pc.seq AS consignment_seq, pc.bl_awb, pc.vessel, pc.qty_pct, pc.eta AS consignment_eta, pc.weight, pc.arrived_at,
    (SELECT count(*) FROM po_consignments x WHERE x.po_id = p.id)::int AS consignment_total,
    (SELECT count(*) FROM activities a WHERE a.clearance_id = c.id) AS total_steps,
    (SELECT count(*) FROM activities a WHERE a.clearance_id = c.id AND a.status <> 'pending') AS closed_steps,
    (SELECT COALESCE(sum(amount),0) FROM activities a WHERE a.clearance_id = c.id AND a.status = 'done') AS total_cost
  FROM clearances c JOIN purchase_orders p ON p.id = c.po_id LEFT JOIN users u ON u.id = c.assigned_to
  LEFT JOIN po_consignments pc ON pc.id = c.consignment_id`;

clearancesRouter.get('/', async (req, res) => {
  const status = req.query.status ? String(req.query.status) : null;
  res.json(await query(`${CLR_LIST} ${status ? 'WHERE c.status = $1' : ''} ORDER BY c.created_at DESC, c.id DESC`, status ? [status] : []));
});

clearancesRouter.get('/:id', async (req, res) => {
  const clr = await one(`${CLR_LIST} WHERE c.id = $1`, [Number(req.params.id)]);
  if (!clr) throw notFound('Clearance');
  clr.activities = await query(`${ACTIVITY_SELECT} WHERE a.clearance_id = $1 ORDER BY a.seq`, [clr.id]);
  // The other consignment clearances of the same PO, for tracing the whole order.
  clr.siblings = await query(`${CLR_LIST} WHERE c.po_id = $1 AND c.id <> $2 ORDER BY pc.seq NULLS FIRST`, [clr.po_id, clr.id]);
  res.json(clr);
});

const assignSchema = z.object({ assigned_to: z.number().int().nullable() });

clearancesRouter.patch('/:id', requirePermission('clearance:record'), async (req, res) => {
  const { assigned_to } = assignSchema.parse(req.body);
  const row = await one('UPDATE clearances SET assigned_to=$1 WHERE id=$2 RETURNING id', [assigned_to, Number(req.params.id)]);
  if (!row) throw notFound('Clearance');
  await audit(pool, req.user!.id, 'assign', 'clearance', row.id, { assigned_to });
  res.json({ ok: true });
});

/** "Mark as Cleared": every step Done or N/A, then costs are posted to the PO's project code. */
clearancesRouter.post('/:id/complete', requirePermission('clearance:complete'), async (req, res) => {
  const id = Number(req.params.id);
  const out = await tx(async (db) => {
    const clr = await one(
      `SELECT c.*, p.project_code, p.po_number FROM clearances c JOIN purchase_orders p ON p.id = c.po_id WHERE c.id = $1 FOR UPDATE OF c`,
      [id],
      db,
    );
    if (!clr) throw notFound('Clearance');
    if (clr.status === 'Cleared') throw new HttpError(409, 'Already cleared');
    const total = await postCosts(db, { direction: 'IMPORT', projectCode: clr.project_code, sourceRef: clr.ref, orderNumber: clr.po_number, clearanceId: id, userId: req.user!.id });
    await db.query(`UPDATE clearances SET status='Cleared', cleared_by=$1, cleared_at=now() WHERE id=$2`, [req.user!.id, id]);
    return { ref: clr.ref, project_code: clr.project_code, total };
  });
  res.json(out);
});
