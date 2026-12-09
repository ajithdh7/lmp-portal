-- What LMP sent (or prepared in Outlook) to forwarders and suppliers, kept on the PO.
CREATE TABLE outbound_messages (
  id          SERIAL PRIMARY KEY,
  po_id       INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  booking_id  INT REFERENCES freight_bookings(id) ON DELETE SET NULL,
  notice_id   INT REFERENCES supplier_notifications(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('booking_request', 'supplier_link')),
  method      TEXT NOT NULL CHECK (method IN ('lmp_email', 'outlook')),
  status      TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'prepared')),
  to_addr     TEXT NOT NULL,
  cc_addr     TEXT NOT NULL DEFAULT '',
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  error       TEXT NOT NULL DEFAULT '',
  sent_by     INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX outbound_messages_po ON outbound_messages (po_id, created_at DESC);
