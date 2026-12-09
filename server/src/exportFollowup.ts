import { query, type Db, pool } from './db.js';

/** Export Incoterm routing, from Fabtech's side as the seller (Incoterms 2020). */
export type ExportWorkflow = 'booking' | 'customer';
export interface ExportRule {
  codes: string[];
  label: string;
  freight: string;
  export_clearance: string;
  insurance: string;
  import_clearance: string;
  action: string;
  trigger: string;
  workflow: ExportWorkflow;
  insurance_required: boolean;
  seller_import_clearance: boolean;
}

const B = 'Buyer (Customer)', S = 'Seller (Fabtech)';
export const EXPORT_RULES: ExportRule[] = [
  { codes: ['EXW'], label: 'EXW (Ex Works)', freight: B, export_clearance: `${B}; Fabtech supplies the documents`, insurance: B, import_clearance: B,
    action: 'Have the goods ready at our premises and agree the collection with the buyer', trigger: 'Customer collection link', workflow: 'customer', insurance_required: false, seller_import_clearance: false },
  { codes: ['FCA'], label: 'FCA (Free Carrier)', freight: B, export_clearance: S, insurance: B, import_clearance: B,
    action: "Clear for export and hand over to the buyer's nominated carrier", trigger: "Customer link for their forwarder's booking", workflow: 'customer', insurance_required: false, seller_import_clearance: false },
  { codes: ['FAS', 'FOB'], label: 'FAS / FOB', freight: B, export_clearance: S, insurance: B, import_clearance: B,
    action: "Clear for export and deliver alongside / on board the buyer's nominated vessel by the cut-off", trigger: "Customer link for their forwarder's booking", workflow: 'customer', insurance_required: false, seller_import_clearance: false },
  { codes: ['CFR', 'CPT'], label: 'CFR / CPT', freight: S, export_clearance: S, insurance: B, import_clearance: B,
    action: 'Book main freight to the named destination with an approved forwarder', trigger: 'Auto-flag: Fabtech books freight', workflow: 'booking', insurance_required: false, seller_import_clearance: false },
  { codes: ['CIF', 'CIP'], label: 'CIF / CIP', freight: S, export_clearance: S, insurance: `${S}: CIF min. ICC (C), CIP ICC (A)`, import_clearance: B,
    action: 'Book main freight and take out cargo insurance for the buyer', trigger: 'Auto-flag: freight + insurance', workflow: 'booking', insurance_required: true, seller_import_clearance: false },
  { codes: ['DAP', 'DPU'], label: 'DAP / DPU', freight: S, export_clearance: S, insurance: `${S} (our risk to destination)`, import_clearance: B,
    action: 'Deliver to the named destination; the buyer clears import', trigger: 'Auto-flag: Fabtech books freight', workflow: 'booking', insurance_required: false, seller_import_clearance: false },
  { codes: ['DDP'], label: 'DDP (Delivered Duty Paid)', freight: S, export_clearance: S, insurance: `${S} (our risk to destination)`, import_clearance: `${S}: duties and taxes too`,
    action: 'Deliver duty paid: also arrange destination customs clearance and pay duties', trigger: 'Auto-flag: freight + destination clearance', workflow: 'booking', insurance_required: false, seller_import_clearance: true },
];

export function exportRuleFor(incoterm: string | null | undefined): ExportRule | null {
  const code = String(incoterm ?? '').trim().toUpperCase().split(/\s+/)[0];
  return EXPORT_RULES.find((r) => r.codes.includes(code)) ?? null;
}

/** Days before the cargo cut-off (or ETD / ship date) when the export declaration and documents must be ready. */
export const PRESHIP_DAYS = 3;

type Tone = 'bs' | 'bw' | 'ba' | 'bd' | 'bn' | 'bp';
export interface ExportTarget {
  consignment_id: number | null; seq: number | null; state: string; label: string; tone: Tone; needs_action: boolean;
  due: string | null; days_to_due: number | null; preship: boolean; booking: any | null; link: any | null; rfq: any | null; shipped: boolean;
}

const RANK: Record<string, number> = {
  unknown_incoterm: 0, freight_to_arrange: 1, quotes_in: 2, customer_submitted: 2, insurance_needed: 2, awaiting_customer_link: 3, correction_requested: 4,
  quotes_requested: 5, awaiting_customer: 5, booking_requested: 6, booked: 8, customer_confirmed: 8, shipped: 10,
};
const daysUntil = (d: string | null) => (d ? Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')) / 86400000) : null);
const iso = (d: unknown) => (d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) : null);

function state(rule: ExportRule | null, shipped: boolean, booking: any, link: any, rfq: any, insuranceRef: string): Pick<ExportTarget, 'state' | 'label' | 'tone' | 'needs_action'> {
  if (shipped) return { state: 'shipped', label: 'Shipped', tone: 'bs', needs_action: false };
  if (!rule) return { state: 'unknown_incoterm', label: 'Incoterm missing: set it to route follow-up', tone: 'bd', needs_action: true };
  if (rule.workflow === 'booking') {
    if (!booking && rfq) {
      const q = `${rfq.quoted}/${rfq.total} quoted`;
      return rfq.quoted > 0 && rfq.quoted === rfq.total
        ? { state: 'quotes_in', label: `Quotes in (${q}): award`, tone: 'ba', needs_action: true }
        : { state: 'quotes_requested', label: `Quotes requested · ${q}`, tone: 'bw', needs_action: false };
    }
    if (!booking) return { state: 'freight_to_arrange', label: 'Freight to book', tone: 'bd', needs_action: true };
    if (booking.status === 'Requested') return { state: 'booking_requested', label: `Booking requested · ${booking.forwarder_name}`, tone: 'bw', needs_action: false };
    if (rule.insurance_required && !(booking.insurance_ref || insuranceRef)) return { state: 'insurance_needed', label: `Booked · cargo insurance needed (${rule.codes.join('/')})`, tone: 'ba', needs_action: true };
    return { state: 'booked', label: `Booked · ${booking.forwarder_name}${booking.booking_ref ? ` · ${booking.booking_ref}` : ''}`, tone: 'bs', needs_action: false };
  }
  if (link?.status === 'Submitted') return { state: 'customer_submitted', label: 'Customer submitted: review', tone: 'ba', needs_action: true };
  if (link?.status === 'Correction Requested') return { state: 'correction_requested', label: 'Correction requested from customer', tone: 'bw', needs_action: false };
  if (link?.status === 'Awaiting Customer') return { state: 'awaiting_customer', label: 'Link sent: awaiting customer', tone: 'bw', needs_action: false };
  if (link?.status === 'Confirmed') return { state: 'customer_confirmed', label: rule.codes.includes('EXW') ? 'Collection agreed' : "Buyer's booking confirmed: deliver by cut-off", tone: 'bs', needs_action: false };
  return { state: 'awaiting_customer_link', label: rule.codes.includes('EXW') ? 'Agree collection with the customer' : "Get the buyer's forwarder booking", tone: 'bw', needs_action: true };
}

export interface ExportFollowup { incoterm: string; rule: ExportRule | null; workflow: ExportWorkflow | null; label: string; tone: Tone; state: string; needs_action: boolean; preship: boolean; targets: ExportTarget[] }

export async function exportFollowupsFor(sos: any[], db: Db = pool): Promise<Map<number, ExportFollowup>> {
  const out = new Map<number, ExportFollowup>();
  if (!sos.length) return out;
  const ids = sos.map((s) => s.id);
  const cons = await query('SELECT * FROM so_consignments WHERE so_id = ANY($1) ORDER BY seq', [ids], db);
  const bookings = await query(`SELECT b.*, f.name AS forwarder_name FROM freight_bookings b JOIN freight_forwarders f ON f.id = b.forwarder_id
     WHERE b.so_id = ANY($1) AND b.status <> 'Cancelled'`, [ids], db);
  const links = await query(`SELECT DISTINCT ON (so_id, COALESCE(so_consignment_id, 0)) * FROM customer_links
     WHERE so_id = ANY($1) AND status <> 'Revoked' ORDER BY so_id, COALESCE(so_consignment_id, 0), id DESC`, [ids], db);
  const rfqs = await query(`SELECT r.id, r.so_id, r.so_consignment_id, count(x.id)::int AS total, count(x.quote_amount)::int AS quoted
     FROM freight_rfqs r JOIN freight_rfq_recipients x ON x.rfq_id = r.id WHERE r.so_id = ANY($1) AND r.status = 'Open' GROUP BY r.id`, [ids], db);
  const key = (s: number, c: number | null) => `${s}:${c ?? 0}`;
  const bMap = new Map(bookings.map((b) => [key(b.so_id, b.so_consignment_id), b]));
  const lMap = new Map(links.map((l) => [key(l.so_id, l.so_consignment_id), l]));
  const rMap = new Map(rfqs.map((r) => [key(r.so_id, r.so_consignment_id), r]));
  for (const so of sos) {
    const rule = exportRuleFor(so.incoterms);
    const mine = cons.filter((c) => c.so_id === so.id);
    const shipments = so.is_partial && mine.length
      ? mine.map((c) => ({ consignment_id: c.id, seq: c.seq, due: iso(c.cutoff_date ?? c.etd ?? c.dispatch_date ?? so.ship_date), shipped: c.shipped }))
      : [{ consignment_id: null, seq: null, due: iso(so.cutoff_date ?? so.etd ?? so.ship_date), shipped: !!so.shipped || so.doc_status === 'Completed' }];
    const targets: ExportTarget[] = shipments.map((s) => {
      const booking = bMap.get(key(so.id, s.consignment_id)) ?? null;
      const link = lMap.get(key(so.id, s.consignment_id)) ?? null;
      const rfq = rMap.get(key(so.id, s.consignment_id)) ?? null;
      const days = daysUntil(s.due);
      return { ...s, ...state(rule, s.shipped, booking, link, rfq, so.insurance_ref), days_to_due: days, booking, link, rfq,
        preship: !s.shipped && days !== null && days <= PRESHIP_DAYS };
    });
    const top = [...targets].sort((a, b) => RANK[a.state] - RANK[b.state])[0];
    out.set(so.id, {
      incoterm: so.incoterms, rule, workflow: rule?.workflow ?? null, tone: top?.tone ?? 'bn', state: top?.state ?? 'none',
      label: !top ? 'No shipments' : targets.length > 1 && top.state !== 'shipped' ? `${top.label} (consignment ${top.seq})` : top.label,
      needs_action: targets.some((t) => t.needs_action), preship: targets.some((t) => t.preship), targets,
    });
  }
  return out;
}

/** In-app notification to the SO's Logistics Officer, or every active Logistics Officer. */
export async function notifyExportLogistics(db: Db, soId: number, title: string, body: string, link: string) {
  const so = (await query('SELECT logistics_officer_id FROM sales_orders WHERE id = $1', [soId], db))[0];
  const users = so?.logistics_officer_id ? [{ id: so.logistics_officer_id }] : await query(`SELECT id FROM users WHERE role = 'logistics' AND active`, [], db);
  for (const u of users) await db.query('INSERT INTO notifications (user_id, title, body, link) VALUES ($1,$2,$3,$4)', [u.id, title, body, link]);
}
