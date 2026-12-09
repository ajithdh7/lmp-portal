-- FR-IMP-003/004/005: Incoterms-based shipment follow-up.
-- Shipment details for a full (non-partial) PO; partial POs keep them per consignment.
ALTER TABLE purchase_orders
  ADD COLUMN bl_awb TEXT NOT NULL DEFAULT '',
  ADD COLUMN vessel TEXT NOT NULL DEFAULT '',
  ADD COLUMN etd DATE,
  ADD COLUMN ship_date DATE,
  ADD COLUMN logistics_officer_id INT REFERENCES users(id);
ALTER TABLE po_consignments
  ADD COLUMN etd DATE,
  ADD COLUMN ship_date DATE;

-- Approved freight forwarder registry (buyer-responsible Incoterms).
CREATE TABLE freight_forwarders (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE,
  contact_name  TEXT NOT NULL DEFAULT '',
  email         TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  modes         TEXT NOT NULL DEFAULT 'Sea, Air',
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Freight booking per shipment (whole PO, or one consignment of a partial PO).
CREATE TABLE freight_bookings (
  id               SERIAL PRIMARY KEY,
  po_id            INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  consignment_id   INT REFERENCES po_consignments(id) ON DELETE CASCADE,
  forwarder_id     INT NOT NULL REFERENCES freight_forwarders(id),
  status           TEXT NOT NULL DEFAULT 'Requested' CHECK (status IN ('Requested', 'Confirmed', 'Cancelled')),
  mode             TEXT NOT NULL DEFAULT 'Sea' CHECK (mode IN ('Sea', 'Air', 'Road')),
  origin           TEXT NOT NULL DEFAULT '',
  destination      TEXT NOT NULL DEFAULT '',
  cargo_ready_date DATE,
  cargo_details    TEXT NOT NULL DEFAULT '',
  booking_ref      TEXT NOT NULL DEFAULT '',
  vessel           TEXT NOT NULL DEFAULT '',
  etd              DATE,
  eta              DATE,
  requested_by     INT REFERENCES users(id),
  requested_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by     INT REFERENCES users(id),
  confirmed_at     TIMESTAMPTZ
);
-- One live booking per shipment.
CREATE UNIQUE INDEX freight_bookings_live ON freight_bookings (po_id, COALESCE(consignment_id, 0)) WHERE status <> 'Cancelled';

-- Supplier shipment notification links (seller-responsible Incoterms).
CREATE TABLE supplier_notifications (
  id              SERIAL PRIMARY KEY,
  po_id           INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  consignment_id  INT REFERENCES po_consignments(id) ON DELETE CASCADE,
  token           TEXT NOT NULL UNIQUE,
  status          TEXT NOT NULL DEFAULT 'Awaiting Supplier'
                  CHECK (status IN ('Awaiting Supplier', 'Submitted', 'Correction Requested', 'Confirmed', 'Revoked')),
  supplier_email  TEXT NOT NULL DEFAULT '',
  expires_at      TIMESTAMPTZ NOT NULL,
  ship_date       DATE,
  bl_awb          TEXT NOT NULL DEFAULT '',
  etd             DATE,
  eta             DATE,
  vessel          TEXT NOT NULL DEFAULT '',
  mode            TEXT NOT NULL DEFAULT '',
  supplier_note   TEXT NOT NULL DEFAULT '',
  submitted_at    TIMESTAMPTZ,
  review_note     TEXT NOT NULL DEFAULT '',
  reviewed_by     INT REFERENCES users(id),
  reviewed_at     TIMESTAMPTZ,
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX supplier_notifications_live ON supplier_notifications (po_id, COALESCE(consignment_id, 0))
  WHERE status IN ('Awaiting Supplier', 'Submitted', 'Correction Requested');

-- In-app notifications (e.g. supplier submitted shipment details).
CREATE TABLE notifications (
  id          SERIAL PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  link        TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at     TIMESTAMPTZ
);
CREATE INDEX notifications_user ON notifications (user_id, created_at DESC);

-- p.* in the view was expanded when it was created, so rebuild it to pick up the new columns.
DROP VIEW po_overview;
CREATE VIEW po_overview AS
SELECT p.*,
  lo.name AS logistics_officer_name,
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
LEFT JOIN users lo ON lo.id = p.logistics_officer_id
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
