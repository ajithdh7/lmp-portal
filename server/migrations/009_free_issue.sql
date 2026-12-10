-- Free issue material: customer-supplied material with no SAP base document. Users key in each line;
-- each line can carry attachments and is cleared like a PO shipment (own CLR reference, steps and costs).
CREATE TABLE free_issues (
  id              SERIAL PRIMARY KEY,
  fi_number       TEXT NOT NULL UNIQUE,
  project_code    TEXT NOT NULL,
  customer        TEXT NOT NULL,
  invoice_ref     TEXT NOT NULL,
  invoice_amount  NUMERIC(14,2) NOT NULL CHECK (invoice_amount >= 0),
  currency        TEXT NOT NULL DEFAULT 'AED',
  incoterms       TEXT NOT NULL DEFAULT '',
  pl_ref          TEXT NOT NULL DEFAULT '',
  uom             TEXT NOT NULL,
  quantity        NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  origin          TEXT NOT NULL DEFAULT '',
  destination     TEXT NOT NULL DEFAULT '',
  ref             TEXT NOT NULL DEFAULT '',
  agent_name      TEXT NOT NULL DEFAULT '',
  ship_status     TEXT NOT NULL DEFAULT 'Pending' CHECK (ship_status IN ('Pending', 'In Transit', 'Arrived')),
  bl_awb          TEXT NOT NULL DEFAULT '',
  eta             DATE,
  arrived_at      TIMESTAMPTZ,
  notes           TEXT NOT NULL DEFAULT '',
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX free_issues_project ON free_issues (project_code);

ALTER TABLE documents ADD COLUMN fi_id INT REFERENCES free_issues(id) ON DELETE CASCADE;
ALTER TABLE documents DROP CONSTRAINT documents_check;
ALTER TABLE documents ADD CONSTRAINT documents_one_owner CHECK (num_nonnulls(po_id, so_id, fi_id) = 1);

ALTER TABLE clearances ALTER COLUMN po_id DROP NOT NULL,
  ADD COLUMN fi_id INT UNIQUE REFERENCES free_issues(id) ON DELETE CASCADE,
  ADD CONSTRAINT clearances_one_source CHECK (num_nonnulls(po_id, fi_id) = 1);
