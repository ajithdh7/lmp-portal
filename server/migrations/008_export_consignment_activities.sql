-- Export activities per consignment, like import clearances: each consignment of a partial SO has its own
-- export steps, completion and cost posting; the SO rolls up (Partially Completed when some are done).
ALTER TABLE activities ADD COLUMN so_consignment_id INT REFERENCES so_consignments(id) ON DELETE CASCADE;
DROP INDEX activities_so_seq;
CREATE UNIQUE INDEX activities_so_seq ON activities (so_id, COALESCE(so_consignment_id, 0), seq) WHERE so_id IS NOT NULL;

ALTER TABLE so_consignments
  ADD COLUMN doc_status TEXT NOT NULL DEFAULT 'Not Started' CHECK (doc_status IN ('Not Started', 'In Progress', 'Completed')),
  ADD COLUMN completed_by INT REFERENCES users(id),
  ADD COLUMN completed_at TIMESTAMPTZ;

ALTER TABLE sales_orders DROP CONSTRAINT sales_orders_doc_status_check;
ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_doc_status_check CHECK (doc_status IN ('Not Started', 'In Progress', 'Partially Completed', 'Completed'));

-- Open partial SOs that already had whole-SO export steps: those steps belong to the first consignment.
WITH moved AS (
  UPDATE activities a SET so_consignment_id = (SELECT c.id FROM so_consignments c WHERE c.so_id = a.so_id ORDER BY c.seq LIMIT 1)
  WHERE a.so_id IN (SELECT s.id FROM sales_orders s WHERE s.is_partial AND s.doc_status <> 'Completed'
                    AND EXISTS (SELECT 1 FROM so_consignments c WHERE c.so_id = s.id))
  RETURNING a.so_consignment_id
)
UPDATE so_consignments SET doc_status = 'In Progress' WHERE id IN (SELECT so_consignment_id FROM moved);
