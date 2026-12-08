-- Partial shipments: one clearance per consignment, each traceable to its PO.
-- A full shipment keeps one clearance for the whole PO (consignment_id NULL).

ALTER TABLE clearances ADD COLUMN consignment_id INT UNIQUE REFERENCES po_consignments(id) ON DELETE RESTRICT;
ALTER TABLE clearances DROP CONSTRAINT clearances_po_id_key;
CREATE UNIQUE INDEX clearances_whole_po ON clearances(po_id) WHERE consignment_id IS NULL;
CREATE INDEX clearances_po ON clearances(po_id);

-- Existing clearances on partial POs covered the arrived consignments: attach each to its first arrived consignment.
UPDATE clearances c SET consignment_id = (
  SELECT pc.id FROM po_consignments pc WHERE pc.po_id = c.po_id ORDER BY pc.arrived DESC, pc.seq LIMIT 1
)
FROM purchase_orders p
WHERE p.id = c.po_id AND p.is_partial AND EXISTS (SELECT 1 FROM po_consignments pc WHERE pc.po_id = c.po_id);

-- Cost postings carry the PO (or SO) number so every cost traces back to its order.
ALTER TABLE cost_postings ADD COLUMN order_number TEXT NOT NULL DEFAULT '';
UPDATE cost_postings cp SET order_number = p.po_number
  FROM activities a JOIN clearances c ON c.id = a.clearance_id JOIN purchase_orders p ON p.id = c.po_id
  WHERE a.id = cp.activity_id;
UPDATE cost_postings cp SET order_number = s.so_number
  FROM activities a JOIN sales_orders s ON s.id = a.so_id
  WHERE a.id = cp.activity_id;

-- One row per PO with its clearance roll-up, used by queues, dashboard and reports.
CREATE VIEW po_overview AS
SELECT p.*,
  (CURRENT_DATE - COALESCE(p.po_date, p.created_at::date)) AS days_outstanding,
  cs.consignment_count, cs.arrived_count,
  cl.clearance_count, cl.cleared_count, cl.whole_clearance_id, cl.whole_clearance_ref,
  CASE
    WHEN cl.clearance_count = 0 THEN 'Not Started'
    WHEN p.is_partial AND cs.consignment_count > 0 AND cl.cleared_count >= cs.consignment_count THEN 'Cleared'
    WHEN p.is_partial AND cl.cleared_count > 0 THEN 'Partially Cleared'
    WHEN NOT p.is_partial AND cl.cleared_count = cl.clearance_count THEN 'Cleared'
    ELSE 'In Progress'
  END AS clearance_status
FROM purchase_orders p
CROSS JOIN LATERAL (
  SELECT count(*)::int AS consignment_count, count(*) FILTER (WHERE arrived)::int AS arrived_count
  FROM po_consignments WHERE po_id = p.id
) cs
CROSS JOIN LATERAL (
  SELECT count(*)::int AS clearance_count,
         count(*) FILTER (WHERE status = 'Cleared')::int AS cleared_count,
         min(id) FILTER (WHERE consignment_id IS NULL) AS whole_clearance_id,
         min(ref) FILTER (WHERE consignment_id IS NULL) AS whole_clearance_ref
  FROM clearances WHERE po_id = p.id
) cl;
