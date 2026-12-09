-- Export Incoterm follow-up from Fabtech's side as the seller: who books freight, who clears export, insurance,
-- forwarder quotes and bookings for seller-arranged freight, and a customer link for buyer-arranged freight.
ALTER TABLE sales_orders
  ADD COLUMN logistics_officer_id INT REFERENCES users(id),
  ADD COLUMN bl_awb TEXT NOT NULL DEFAULT '',
  ADD COLUMN vessel TEXT NOT NULL DEFAULT '',
  ADD COLUMN booking_ref TEXT NOT NULL DEFAULT '',
  ADD COLUMN forwarder_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN cutoff_date DATE,
  ADD COLUMN etd DATE,
  ADD COLUMN eta DATE,
  ADD COLUMN insurance_ref TEXT NOT NULL DEFAULT '',
  ADD COLUMN shipped BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN shipped_at TIMESTAMPTZ;
ALTER TABLE so_consignments
  ADD COLUMN bl_awb TEXT NOT NULL DEFAULT '',
  ADD COLUMN vessel TEXT NOT NULL DEFAULT '',
  ADD COLUMN booking_ref TEXT NOT NULL DEFAULT '',
  ADD COLUMN forwarder_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN cutoff_date DATE,
  ADD COLUMN etd DATE,
  ADD COLUMN eta DATE;

-- Bookings and quote requests now serve SOs too: exactly one of po_id / so_id is set.
ALTER TABLE freight_bookings ALTER COLUMN po_id DROP NOT NULL,
  ADD COLUMN so_id INT REFERENCES sales_orders(id) ON DELETE CASCADE,
  ADD COLUMN so_consignment_id INT REFERENCES so_consignments(id) ON DELETE CASCADE,
  ADD COLUMN insurance_ref TEXT NOT NULL DEFAULT '',
  ADD CONSTRAINT freight_bookings_one_order CHECK ((po_id IS NULL) <> (so_id IS NULL));
CREATE UNIQUE INDEX freight_bookings_live_so ON freight_bookings (so_id, COALESCE(so_consignment_id, 0)) WHERE so_id IS NOT NULL AND status <> 'Cancelled';

ALTER TABLE freight_rfqs ALTER COLUMN po_id DROP NOT NULL,
  ADD COLUMN so_id INT REFERENCES sales_orders(id) ON DELETE CASCADE,
  ADD COLUMN so_consignment_id INT REFERENCES so_consignments(id) ON DELETE CASCADE,
  ADD CONSTRAINT freight_rfqs_one_order CHECK ((po_id IS NULL) <> (so_id IS NULL));
CREATE UNIQUE INDEX freight_rfqs_open_so ON freight_rfqs (so_id, COALESCE(so_consignment_id, 0)) WHERE so_id IS NOT NULL AND status = 'Open';

-- Customer link: for EXW/FCA/FAS/FOB the buyer (or their forwarder) tells us their booking / collection details.
CREATE TABLE customer_links (
  id               SERIAL PRIMARY KEY,
  so_id            INT NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  so_consignment_id INT REFERENCES so_consignments(id) ON DELETE CASCADE,
  token            TEXT NOT NULL UNIQUE,
  status           TEXT NOT NULL DEFAULT 'Awaiting Customer'
                   CHECK (status IN ('Awaiting Customer', 'Submitted', 'Correction Requested', 'Confirmed', 'Revoked')),
  customer_email   TEXT NOT NULL DEFAULT '',
  expires_at       TIMESTAMPTZ NOT NULL,
  forwarder_name   TEXT NOT NULL DEFAULT '',
  forwarder_contact TEXT NOT NULL DEFAULT '',
  booking_ref      TEXT NOT NULL DEFAULT '',
  mode             TEXT NOT NULL DEFAULT '',
  vessel           TEXT NOT NULL DEFAULT '',
  collection_date  DATE,
  cutoff_date      DATE,
  etd              DATE,
  eta              DATE,
  customer_note    TEXT NOT NULL DEFAULT '',
  submitted_at     TIMESTAMPTZ,
  review_note      TEXT NOT NULL DEFAULT '',
  reviewed_by      INT REFERENCES users(id),
  reviewed_at      TIMESTAMPTZ,
  created_by       INT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customer_links_live ON customer_links (so_id, COALESCE(so_consignment_id, 0))
  WHERE status IN ('Awaiting Customer', 'Submitted', 'Correction Requested');
CREATE TABLE customer_link_files (
  id          SERIAL PRIMARY KEY,
  link_id     INT NOT NULL REFERENCES customer_links(id) ON DELETE CASCADE,
  file_id     INT NOT NULL REFERENCES files(id),
  doc_type    TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE outbound_messages ALTER COLUMN po_id DROP NOT NULL,
  ADD COLUMN so_id INT REFERENCES sales_orders(id) ON DELETE CASCADE,
  ADD COLUMN customer_link_id INT REFERENCES customer_links(id) ON DELETE SET NULL;
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_kind_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_kind_check CHECK (kind IN ('booking_request', 'supplier_link', 'rfq', 'customer_link'));
CREATE INDEX outbound_messages_so ON outbound_messages (so_id, created_at DESC);
