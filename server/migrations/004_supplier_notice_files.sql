-- Files a supplier attaches to a shipment notification (BL/AWB copy, invoice, packing list...), max 5 MB each.
CREATE TABLE supplier_notice_files (
  id          SERIAL PRIMARY KEY,
  notice_id   INT NOT NULL REFERENCES supplier_notifications(id) ON DELETE CASCADE,
  file_id     INT NOT NULL REFERENCES files(id),
  doc_type    TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX supplier_notice_files_notice ON supplier_notice_files (notice_id);
