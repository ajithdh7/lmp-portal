import { query, type Db, pool } from './db.js';

/** FR-IMP-003: who arranges freight and insurance for each Incoterm, and what the Logistics Officer must do. */
export type Workflow = 'booking' | 'supplier';
export interface IncotermRule {
  codes: string[];
  label: string;
  freight: 'Buyer (Company)' | 'Seller (Supplier)';
  insurance: string;
  action: string;
  trigger: string;
  workflow: Workflow;
  monitorOnly: boolean;
}

export const INCOTERM_RULES: IncotermRule[] = [
  { codes: ['EXW'], label: 'EXW (Ex Works)', freight: 'Buyer (Company)', insurance: 'Buyer (Company)',
    action: 'Arrange a freight forwarder and collection', trigger: 'Auto-flag for freight arrangement', workflow: 'booking', monitorOnly: false },
  { codes: ['FCA'], label: 'FCA (Free Carrier)', freight: 'Buyer (Company)', insurance: 'Buyer (Company)',
    action: 'Arrange main carriage from the named point', trigger: 'Auto-flag for freight arrangement', workflow: 'booking', monitorOnly: false },
  { codes: ['FOB'], label: 'FOB (Free on Board)', freight: 'Buyer (Company)', insurance: 'Buyer (Company)',
    action: 'Arrange ocean/air freight from the port of origin', trigger: 'Auto-flag for freight arrangement', workflow: 'booking', monitorOnly: false },
  { codes: ['CFR', 'CIF'], label: 'CFR / CIF', freight: 'Seller (Supplier)', insurance: 'CFR: Buyer (Company) · CIF: Seller (Supplier)',
    action: 'Supplier arranges freight; await the shipment notification', trigger: 'Supplier notification', workflow: 'supplier', monitorOnly: false },
  { codes: ['DAP', 'DDP'], label: 'DAP / DDP', freight: 'Seller (Supplier)', insurance: 'Seller (Supplier)',
    action: 'Supplier delivers; monitor arrival and customs only', trigger: 'Arrival alert', workflow: 'supplier', monitorOnly: true },
];

export function ruleFor(incoterm: string | null | undefined): IncotermRule | null {
  const code = String(incoterm ?? '').trim().toUpperCase().split(/\s+/)[0];
  return INCOTERM_RULES.find((r) => r.codes.includes(code)) ?? null;
}

export const PREFILING_DAYS = 3;

type Tone = 'bs' | 'bw' | 'ba' | 'bd' | 'bn' | 'bp';
export interface TargetFollowup {
  consignment_id: number | null;
  seq: number | null;
  state: string;
  label: string;
  tone: Tone;
  needs_action: boolean;
  eta: string | null;
  days_to_eta: number | null;
  prefiling: boolean;
  booking: any | null;
  notice: any | null;
  rfq: any | null;
}
export interface Followup {
  incoterm: string;
  rule: IncotermRule | null;
  workflow: Workflow | null;
  label: string;
  tone: Tone;
  state: string;
  needs_action: boolean;
  prefiling: boolean;
  targets: TargetFollowup[];
}

// Lower rank = shown first when a PO has several shipments in different states.
const RANK: Record<string, number> = {
  unknown_incoterm: 0, freight_to_arrange: 1, quotes_in: 2, supplier_submitted: 2, quotes_requested: 5, awaiting_supplier_link: 3, correction_requested: 4,
  awaiting_supplier: 5, booking_requested: 6, monitor_arrival: 7, booked: 8, supplier_confirmed: 9, arrived: 10,
};

const daysUntil = (d: string | null) => (d ? Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')) / 86400000) : null);

function targetState(rule: IncotermRule | null, arrived: boolean, booking: any, notice: any, rfq: any): Pick<TargetFollowup, 'state' | 'label' | 'tone' | 'needs_action'> {
  if (arrived) return { state: 'arrived', label: 'Arrived', tone: 'bs', needs_action: false };
  if (!rule) return { state: 'unknown_incoterm', label: 'Incoterm missing — set it to route follow-up', tone: 'bd', needs_action: true };
  if (rule.workflow === 'booking') {
    if (!booking && rfq) {
      const q = `${rfq.quoted}/${rfq.total} quoted`;
      return rfq.quoted > 0 && rfq.quoted === rfq.total
        ? { state: 'quotes_in', label: `Quotes in (${q}) — award`, tone: 'ba', needs_action: true }
        : { state: 'quotes_requested', label: `Quotes requested · ${q}`, tone: 'bw', needs_action: false };
    }
    if (!booking) return { state: 'freight_to_arrange', label: 'Freight to arrange', tone: 'bd', needs_action: true };
    if (booking.status === 'Requested') return { state: 'booking_requested', label: `Booking requested · ${booking.forwarder_name}`, tone: 'bw', needs_action: false };
    return { state: 'booked', label: `Booked · ${booking.forwarder_name}${booking.booking_ref ? ` · ${booking.booking_ref}` : ''}`, tone: 'bs', needs_action: false };
  }
  if (notice?.status === 'Submitted') return { state: 'supplier_submitted', label: 'Supplier submitted — review', tone: 'ba', needs_action: true };
  if (notice?.status === 'Correction Requested') return { state: 'correction_requested', label: 'Correction requested from supplier', tone: 'bw', needs_action: false };
  if (notice?.status === 'Awaiting Supplier') return { state: 'awaiting_supplier', label: 'Link sent — awaiting supplier', tone: 'bw', needs_action: false };
  if (notice?.status === 'Confirmed') {
    return rule.monitorOnly
      ? { state: 'monitor_arrival', label: 'Shipment confirmed — monitor arrival', tone: 'bs', needs_action: false }
      : { state: 'supplier_confirmed', label: 'Shipment confirmed', tone: 'bs', needs_action: false };
  }
  return rule.monitorOnly
    ? { state: 'monitor_arrival', label: 'Monitor arrival', tone: 'bn', needs_action: false }
    : { state: 'awaiting_supplier_link', label: 'Awaiting supplier notification', tone: 'bw', needs_action: true };
}

/** Works out the follow-up state for each PO (and each consignment of a partial PO). */
export async function followupsFor(pos: any[], db: Db = pool): Promise<Map<number, Followup>> {
  const out = new Map<number, Followup>();
  if (!pos.length) return out;
  const ids = pos.map((p) => p.id);
  const cons = await query('SELECT id, po_id, seq, eta, arrived FROM po_consignments WHERE po_id = ANY($1) ORDER BY seq', [ids], db);
  const bookings = await query(
    `SELECT b.*, f.name AS forwarder_name FROM freight_bookings b JOIN freight_forwarders f ON f.id = b.forwarder_id
     WHERE b.po_id = ANY($1) AND b.status <> 'Cancelled'`, [ids], db);
  // Latest non-revoked notice per shipment.
  const notices = await query(
    `SELECT DISTINCT ON (po_id, COALESCE(consignment_id, 0)) * FROM supplier_notifications
     WHERE po_id = ANY($1) AND status <> 'Revoked' ORDER BY po_id, COALESCE(consignment_id, 0), id DESC`, [ids], db);
  const rfqs = await query(
    `SELECT r.id, r.po_id, r.consignment_id, count(x.id)::int AS total, count(x.quote_amount)::int AS quoted
     FROM freight_rfqs r JOIN freight_rfq_recipients x ON x.rfq_id = r.id WHERE r.po_id = ANY($1) AND r.status = 'Open'
     GROUP BY r.id`, [ids], db);
  const key = (poId: number, cid: number | null) => `${poId}:${cid ?? 0}`;
  const rMap = new Map(rfqs.map((r) => [key(r.po_id, r.consignment_id), r]));
  const bMap = new Map(bookings.map((b) => [key(b.po_id, b.consignment_id), b]));
  const nMap = new Map(notices.map((n) => [key(n.po_id, n.consignment_id), n]));

  for (const po of pos) {
    const rule = ruleFor(po.incoterms);
    const shipments = po.is_partial
      ? cons.filter((c) => c.po_id === po.id).map((c) => ({ consignment_id: c.id, seq: c.seq, eta: c.eta, arrived: c.arrived }))
      : [{ consignment_id: null, seq: null, eta: po.eta, arrived: po.ship_status === 'Arrived' }];
    const targets: TargetFollowup[] = shipments.map((s) => {
      const booking = bMap.get(key(po.id, s.consignment_id)) ?? null;
      const notice = nMap.get(key(po.id, s.consignment_id)) ?? null;
      const rfq = rMap.get(key(po.id, s.consignment_id)) ?? null;
      const days = daysUntil(s.eta);
      return {
        ...s, ...targetState(rule, s.arrived, booking, notice, rfq), days_to_eta: days, rfq,
        prefiling: !s.arrived && days !== null && days >= 0 && days <= PREFILING_DAYS, booking, notice,
      };
    });
    const top = [...targets].sort((a, b) => RANK[a.state] - RANK[b.state])[0];
    const label = !top ? (rule ? 'No shipments yet' : 'Incoterm missing') : po.is_partial && targets.length > 1 && top.state !== 'arrived'
      ? `${top.label} (consignment ${top.seq})` : top.label;
    out.set(po.id, {
      incoterm: po.incoterms, rule, workflow: rule?.workflow ?? null, label, tone: top?.tone ?? 'bn', state: top?.state ?? 'none',
      needs_action: targets.some((t) => t.needs_action), prefiling: targets.some((t) => t.prefiling), targets,
    });
  }
  return out;
}

/** Sends an in-app notification to the PO's Logistics Officer, or to every active Logistics Officer if none is assigned. */
export async function notifyLogistics(db: Db, poId: number, title: string, body: string, link: string) {
  const po = (await query('SELECT logistics_officer_id FROM purchase_orders WHERE id = $1', [poId], db))[0];
  const users = po?.logistics_officer_id
    ? [{ id: po.logistics_officer_id }]
    : await query(`SELECT id FROM users WHERE role = 'logistics' AND active`, [], db);
  for (const u of users) {
    await db.query('INSERT INTO notifications (user_id, title, body, link) VALUES ($1,$2,$3,$4)', [u.id, title, body, link]);
  }
}
