import { Router } from 'express';
import { one, query } from '../db.js';

export const dashboardRouter = Router();

dashboardRouter.get('/', async (_req, res) => {
  const kpis = await one(`SELECT
      (SELECT count(*) FROM po_overview WHERE clearance_status <> 'Cleared')::int AS active_pos,
      (SELECT count(*) FROM po_overview WHERE is_partial AND clearance_status <> 'Cleared')::int AS partial_pos,
      (SELECT count(*) FROM clearances WHERE status = 'In Progress')::int AS clearances_in_progress,
      (SELECT count(*) FROM clearances WHERE status = 'Cleared')::int AS clearances_cleared,
      (SELECT count(*) FROM sales_orders WHERE doc_status <> 'Completed')::int AS active_sos,
      (SELECT COALESCE(sum(amount),0) FROM cost_postings WHERE posted_at >= date_trunc('month', now())) AS month_costs,
      (SELECT count(DISTINCT project_code) FROM cost_postings WHERE posted_at >= date_trunc('month', now()))::int AS month_projects`);

  // Arrived and not yet in clearance: whole POs, and each arrived consignment of a partial PO.
  const readyToClear = await query(`
    SELECT p.id, p.po_number, p.vendor, NULL::int AS consignment_seq FROM purchase_orders p
      WHERE NOT p.is_partial AND p.ship_status = 'Arrived' AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.po_id = p.id)
    UNION ALL
    SELECT p.id, p.po_number, p.vendor, pc.seq FROM po_consignments pc JOIN purchase_orders p ON p.id = pc.po_id
      WHERE p.is_partial AND pc.arrived AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.consignment_id = pc.id)
    ORDER BY 2, 4 LIMIT 10`);
  const partialInProgress = await query(`SELECT id, po_number, vendor, consignment_count AS total, arrived_count AS arrived,
      clearance_count, cleared_count
    FROM po_overview WHERE is_partial AND clearance_count > 0 AND clearance_status <> 'Cleared' ORDER BY po_number LIMIT 10`);
  const overdue = await query(`SELECT id, po_number, vendor, days_outstanding AS days, (consignment_count - arrived_count) AS pending_consignments
    FROM po_overview WHERE clearance_status <> 'Cleared' AND days_outstanding > 30 ORDER BY days DESC LIMIT 10`);
  const soDueSoon = await query(`SELECT id, so_number, customer, (ship_date - CURRENT_DATE) AS days_left FROM sales_orders
    WHERE doc_status <> 'Completed' AND ship_date IS NOT NULL AND ship_date - CURRENT_DATE <= 5 ORDER BY ship_date LIMIT 10`);
  const pos = await query(`SELECT id, po_number, vendor, ship_status, clearance_status FROM po_overview ORDER BY updated_at DESC LIMIT 8`);
  const sos = await query(`SELECT id, so_number, customer, doc_status, (ship_date - CURRENT_DATE) AS days_left
    FROM sales_orders ORDER BY updated_at DESC LIMIT 8`);
  res.json({ kpis, alerts: { readyToClear, partialInProgress, overdue, soDueSoon }, pos, sos });
});
