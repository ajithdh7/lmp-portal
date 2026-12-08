import { Router } from 'express';
import { one, query } from '../db.js';

export const dashboardRouter = Router();

dashboardRouter.get('/', async (_req, res) => {
  const kpis = await one(`SELECT
      (SELECT count(*) FROM purchase_orders p LEFT JOIN clearances c ON c.po_id = p.id WHERE COALESCE(c.status,'') <> 'Cleared') AS active_pos,
      (SELECT count(*) FROM purchase_orders p LEFT JOIN clearances c ON c.po_id = p.id WHERE p.is_partial AND COALESCE(c.status,'') <> 'Cleared') AS partial_pos,
      (SELECT count(*) FROM clearances WHERE status = 'In Progress') AS clearances_in_progress,
      (SELECT count(*) FROM clearances WHERE status = 'Cleared') AS clearances_cleared,
      (SELECT count(*) FROM sales_orders WHERE doc_status <> 'Completed') AS active_sos,
      (SELECT COALESCE(sum(amount),0) FROM cost_postings WHERE posted_at >= date_trunc('month', now())) AS month_costs,
      (SELECT count(DISTINCT project_code) FROM cost_postings WHERE posted_at >= date_trunc('month', now())) AS month_projects`);

  const readyToClear = await query(`SELECT p.id, p.po_number, p.vendor FROM purchase_orders p
    WHERE NOT EXISTS (SELECT 1 FROM clearances c WHERE c.po_id = p.id)
      AND (p.ship_status = 'Arrived' OR EXISTS (SELECT 1 FROM po_consignments pc WHERE pc.po_id = p.id AND pc.arrived))
    ORDER BY p.created_at LIMIT 10`);
  const partialInProgress = await query(`SELECT c.id AS clearance_id, c.ref, p.po_number, p.vendor,
      (SELECT count(*) FROM po_consignments pc WHERE pc.po_id = p.id AND pc.arrived) AS arrived,
      (SELECT count(*) FROM po_consignments pc WHERE pc.po_id = p.id) AS total
    FROM clearances c JOIN purchase_orders p ON p.id = c.po_id WHERE c.status = 'In Progress' AND p.is_partial LIMIT 10`);
  const overdue = await query(`SELECT p.id, p.po_number, p.vendor, (CURRENT_DATE - COALESCE(p.po_date, p.created_at::date)) AS days,
      (SELECT count(*) FROM po_consignments pc WHERE pc.po_id = p.id AND NOT pc.arrived) AS pending_consignments
    FROM purchase_orders p LEFT JOIN clearances c ON c.po_id = p.id
    WHERE COALESCE(c.status,'') <> 'Cleared' AND (CURRENT_DATE - COALESCE(p.po_date, p.created_at::date)) > 30
    ORDER BY days DESC LIMIT 10`);
  const soDueSoon = await query(`SELECT id, so_number, customer, (ship_date - CURRENT_DATE) AS days_left FROM sales_orders
    WHERE doc_status <> 'Completed' AND ship_date IS NOT NULL AND ship_date - CURRENT_DATE <= 5 ORDER BY ship_date LIMIT 10`);
  const pos = await query(`SELECT p.id, p.po_number, p.vendor, p.ship_status, COALESCE(c.status,'Not Started') AS clearance_status
    FROM purchase_orders p LEFT JOIN clearances c ON c.po_id = p.id ORDER BY p.updated_at DESC LIMIT 8`);
  const sos = await query(`SELECT id, so_number, customer, doc_status, (ship_date - CURRENT_DATE) AS days_left
    FROM sales_orders ORDER BY updated_at DESC LIMIT 8`);
  res.json({ kpis, alerts: { readyToClear, partialInProgress, overdue, soDueSoon }, pos, sos });
});
