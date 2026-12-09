-- Request for quotation to several approved forwarders at once, with the packing list attached.
CREATE TABLE freight_rfqs (
  id                SERIAL PRIMARY KEY,
  po_id             INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  consignment_id    INT REFERENCES po_consignments(id) ON DELETE CASCADE,
  status            TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Awarded', 'Cancelled')),
  mode              TEXT NOT NULL DEFAULT 'Sea' CHECK (mode IN ('Sea', 'Air', 'Road')),
  origin            TEXT NOT NULL,
  destination       TEXT NOT NULL,
  cargo_ready_date  DATE,
  cargo_details     TEXT NOT NULL DEFAULT '',
  quote_due         DATE,
  packing_list_file_id INT REFERENCES files(id),
  booking_id        INT REFERENCES freight_bookings(id) ON DELETE SET NULL,
  created_by        INT REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One open RFQ per shipment.
CREATE UNIQUE INDEX freight_rfqs_open ON freight_rfqs (po_id, COALESCE(consignment_id, 0)) WHERE status = 'Open';

CREATE TABLE freight_rfq_recipients (
  id             SERIAL PRIMARY KEY,
  rfq_id         INT NOT NULL REFERENCES freight_rfqs(id) ON DELETE CASCADE,
  forwarder_id   INT NOT NULL REFERENCES freight_forwarders(id),
  quote_amount   NUMERIC(14,2),
  quote_currency TEXT NOT NULL DEFAULT 'AED',
  transit_days   INT,
  valid_until    DATE,
  quote_notes    TEXT NOT NULL DEFAULT '',
  quoted_at      TIMESTAMPTZ,
  awarded        BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (rfq_id, forwarder_id)
);

ALTER TABLE outbound_messages ADD COLUMN rfq_id INT REFERENCES freight_rfqs(id) ON DELETE SET NULL;
ALTER TABLE outbound_messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '';
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_kind_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_kind_check CHECK (kind IN ('booking_request', 'supplier_link', 'rfq'));
