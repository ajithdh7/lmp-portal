-- LMP Portal: initial schema
-- Money is stored as NUMERIC(14,2) in AED.

CREATE TYPE user_role AS ENUM ('admin', 'customs', 'logistics', 'finance');
CREATE TYPE trade_class AS ENUM ('IMPORT', 'EXPORT', 'LOCAL');
CREATE TYPE account_direction AS ENUM ('IMPORT', 'EXPORT', 'BOTH');
CREATE TYPE activity_status AS ENUM ('pending', 'done', 'na');

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          user_role NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tax_codes (
  code           TEXT PRIMARY KEY,
  description    TEXT NOT NULL DEFAULT '',
  classification trade_class NOT NULL
);

CREATE TABLE payment_accounts (
  id        SERIAL PRIMARY KEY,
  name      TEXT NOT NULL UNIQUE,
  type      TEXT NOT NULL DEFAULT '',
  direction account_direction NOT NULL DEFAULT 'BOTH',
  active    BOOLEAN NOT NULL DEFAULT TRUE
);

-- The ordered steps created when a clearance (IMPORT) or export (EXPORT) starts.
CREATE TABLE activity_templates (
  id                 SERIAL PRIMARY KEY,
  kind               trade_class NOT NULL CHECK (kind IN ('IMPORT', 'EXPORT')),
  seq                INT NOT NULL,
  name               TEXT NOT NULL,
  payment_account_id INT REFERENCES payment_accounts(id),
  UNIQUE (kind, seq)
);

CREATE TABLE files (
  id            SERIAL PRIMARY KEY,
  storage_key   TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    INT NOT NULL,
  uploaded_by   INT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE uploads (
  id            SERIAL PRIMARY KEY,
  file_name     TEXT NOT NULL,
  file_type     TEXT NOT NULL CHECK (file_type IN ('PO', 'SO')),
  uploaded_by   INT REFERENCES users(id),
  uploaded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  import_count  INT NOT NULL DEFAULT 0,
  export_count  INT NOT NULL DEFAULT 0,
  local_count   INT NOT NULL DEFAULT 0,
  partial_count INT NOT NULL DEFAULT 0,
  skipped       JSONB NOT NULL DEFAULT '[]'::jsonb,
  status        TEXT NOT NULL DEFAULT 'Processed'
);

CREATE TABLE purchase_orders (
  id            SERIAL PRIMARY KEY,
  po_number     TEXT NOT NULL UNIQUE,
  vendor        TEXT NOT NULL,
  incoterms     TEXT NOT NULL DEFAULT '',
  value         NUMERIC(14,2) NOT NULL DEFAULT 0,
  currency      TEXT NOT NULL DEFAULT 'AED',
  po_date       DATE,
  eta           DATE,
  project_code  TEXT NOT NULL DEFAULT '',
  tax_code      TEXT NOT NULL DEFAULT '',
  ship_status   TEXT NOT NULL DEFAULT 'Pending'
                CHECK (ship_status IN ('Pending', 'In Transit', 'Partial', 'Arrived')),
  is_partial    BOOLEAN NOT NULL DEFAULT FALSE,
  upload_id     INT REFERENCES uploads(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE po_consignments (
  id          SERIAL PRIMARY KEY,
  po_id       INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  seq         INT NOT NULL,
  bl_awb      TEXT NOT NULL DEFAULT '',
  vessel      TEXT NOT NULL DEFAULT '',
  qty_pct     NUMERIC(5,2),
  eta         DATE,
  weight      TEXT NOT NULL DEFAULT '',
  arrived     BOOLEAN NOT NULL DEFAULT FALSE,
  arrived_at  TIMESTAMPTZ,
  UNIQUE (po_id, seq)
);

CREATE TABLE clearances (
  id           SERIAL PRIMARY KEY,
  ref          TEXT NOT NULL UNIQUE,
  po_id        INT NOT NULL UNIQUE REFERENCES purchase_orders(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'In Progress' CHECK (status IN ('In Progress', 'Cleared')),
  assigned_to  INT REFERENCES users(id),
  created_by   INT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  cleared_by   INT REFERENCES users(id),
  cleared_at   TIMESTAMPTZ
);

CREATE TABLE sales_orders (
  id            SERIAL PRIMARY KEY,
  so_number     TEXT NOT NULL UNIQUE,
  customer      TEXT NOT NULL,
  destination   TEXT NOT NULL DEFAULT '',
  incoterms     TEXT NOT NULL DEFAULT '',
  value         NUMERIC(14,2) NOT NULL DEFAULT 0,
  currency      TEXT NOT NULL DEFAULT 'AED',
  ship_date     DATE,
  project_code  TEXT NOT NULL DEFAULT '',
  tax_code      TEXT NOT NULL DEFAULT '',
  doc_status    TEXT NOT NULL DEFAULT 'Not Started'
                CHECK (doc_status IN ('Not Started', 'In Progress', 'Completed')),
  is_partial    BOOLEAN NOT NULL DEFAULT FALSE,
  completed_by  INT REFERENCES users(id),
  completed_at  TIMESTAMPTZ,
  upload_id     INT REFERENCES uploads(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE so_consignments (
  id            SERIAL PRIMARY KEY,
  so_id         INT NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  seq           INT NOT NULL,
  boe           TEXT NOT NULL DEFAULT '',
  carrier       TEXT NOT NULL DEFAULT '',
  qty_pct       NUMERIC(5,2),
  dispatch_date DATE,
  weight        TEXT NOT NULL DEFAULT '',
  shipped       BOOLEAN NOT NULL DEFAULT FALSE,
  shipped_at    TIMESTAMPTZ,
  UNIQUE (so_id, seq)
);

-- One row per clearance step (import) or export step.
CREATE TABLE activities (
  id                 SERIAL PRIMARY KEY,
  clearance_id       INT REFERENCES clearances(id) ON DELETE CASCADE,
  so_id              INT REFERENCES sales_orders(id) ON DELETE CASCADE,
  seq                INT NOT NULL,
  name               TEXT NOT NULL,
  payment_account_id INT REFERENCES payment_accounts(id),
  status             activity_status NOT NULL DEFAULT 'pending',
  reference          TEXT NOT NULL DEFAULT '',
  amount             NUMERIC(14,2),
  paid_on            DATE,
  receipt_file_id    INT REFERENCES files(id),
  updated_by         INT REFERENCES users(id),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((clearance_id IS NULL) <> (so_id IS NULL))
);
CREATE UNIQUE INDEX activities_clearance_seq ON activities(clearance_id, seq) WHERE clearance_id IS NOT NULL;
CREATE UNIQUE INDEX activities_so_seq ON activities(so_id, seq) WHERE so_id IS NOT NULL;

-- Shipping documents attached to a PO or SO.
CREATE TABLE documents (
  id         SERIAL PRIMARY KEY,
  po_id      INT REFERENCES purchase_orders(id) ON DELETE CASCADE,
  so_id      INT REFERENCES sales_orders(id) ON DELETE CASCADE,
  doc_type   TEXT NOT NULL,
  file_id    INT NOT NULL REFERENCES files(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((po_id IS NULL) <> (so_id IS NULL))
);

-- Costs posted to a project code when a clearance is Cleared or an export Completed.
CREATE TABLE cost_postings (
  id                 SERIAL PRIMARY KEY,
  project_code       TEXT NOT NULL,
  direction          trade_class NOT NULL CHECK (direction IN ('IMPORT', 'EXPORT')),
  source_ref         TEXT NOT NULL,
  activity_id        INT NOT NULL UNIQUE REFERENCES activities(id) ON DELETE CASCADE,
  activity_name      TEXT NOT NULL,
  payment_account_id INT REFERENCES payment_accounts(id),
  amount             NUMERIC(14,2) NOT NULL,
  posted_by          INT REFERENCES users(id),
  posted_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cost_postings_project ON cost_postings(project_code);

CREATE TABLE audit_log (
  id        BIGSERIAL PRIMARY KEY,
  user_id   INT REFERENCES users(id),
  action    TEXT NOT NULL,
  entity    TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details   JSONB NOT NULL DEFAULT '{}'::jsonb,
  at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
