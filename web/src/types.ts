export type Permission =
  | 'upload:create' | 'shipment:update' | 'documents:upload' | 'clearance:create' | 'clearance:record'
  | 'clearance:complete' | 'export:record' | 'export:complete' | 'reports:view' | 'settings:manage';

export interface Me { id: number; name: string; email: string; role: string; roleLabel: string; permissions: Permission[] }

export interface Doc { id: number; doc_type: string; created_at: string; file_id: number; original_name: string }

export interface PO {
  id: number; po_number: string; vendor: string; incoterms: string; value: number; currency: string;
  po_date: string | null; eta: string | null; project_code: string; tax_code: string;
  ship_status: 'Pending' | 'In Transit' | 'Partial' | 'Arrived'; is_partial: boolean;
  clearance_status: 'Not Started' | 'In Progress' | 'Partially Cleared' | 'Cleared';
  clearance_count: number; cleared_count: number; whole_clearance_id: number | null; whole_clearance_ref: string | null;
  days_outstanding: number; consignment_count: number; arrived_count: number;
  bl_awb: string; vessel: string; etd: string | null; ship_date: string | null;
  logistics_officer_id: number | null; logistics_officer_name: string | null;
  followup?: Followup; bookings?: Booking[]; supplier_notices?: SupplierNotice[]; messages?: OutboundMessage[]; rfqs?: Rfq[];
  consignments?: POConsignment[]; clearances?: POClearance[]; documents?: Doc[];
}

export type Tone = 'bs' | 'bw' | 'ba' | 'bd' | 'bn' | 'bp';
export interface IncotermRule {
  codes: string[]; label: string; freight: string; insurance: string; action: string; trigger: string;
  workflow: 'booking' | 'supplier'; monitorOnly: boolean;
}
export interface FollowupTarget {
  consignment_id: number | null; seq: number | null; state: string; label: string; tone: Tone; needs_action: boolean;
  eta: string | null; days_to_eta: number | null; prefiling: boolean; booking: Booking | null; notice: SupplierNotice | null;
}
export interface Followup {
  incoterm: string; rule: IncotermRule | null; workflow: 'booking' | 'supplier' | null; label: string; tone: Tone; state: string;
  needs_action: boolean; prefiling: boolean; targets: FollowupTarget[];
}
export interface Forwarder { id: number; name: string; contact_name: string; email: string; phone: string; modes: string; active: boolean }
export interface Booking {
  id: number; po_id: number; consignment_id: number | null; consignment_seq?: number | null; forwarder_id: number; forwarder_name: string; forwarder_email?: string;
  status: 'Requested' | 'Confirmed' | 'Cancelled'; mode: 'Sea' | 'Air' | 'Road'; origin: string; destination: string; cargo_ready_date: string | null;
  cargo_details: string; booking_ref: string; vessel: string; etd: string | null; eta: string | null; requested_at: string; requested_by_name?: string;
  confirmed_at: string | null; last_message?: OutboundMessage | null;
}
export interface SupplierNotice {
  id: number; po_id: number; consignment_id: number | null; consignment_seq?: number | null; token: string;
  status: 'Awaiting Supplier' | 'Submitted' | 'Correction Requested' | 'Confirmed' | 'Revoked'; supplier_email: string; expires_at: string;
  ship_date: string | null; bl_awb: string; etd: string | null; eta: string | null; vessel: string; mode: string; supplier_note: string;
  submitted_at: string | null; review_note: string; reviewed_at: string | null; reviewed_by_name?: string | null; created_at: string;
  files?: { id: number; doc_type: string; file_id: number; original_name: string; size_bytes: number; mime_type: string }[];
  last_message?: OutboundMessage | null;
}
export interface OutboundMessage {
  id: number; booking_id: number | null; notice_id: number | null; rfq_id: number | null; kind: 'booking_request' | 'supplier_link' | 'rfq'; method: 'lmp_email' | 'outlook';
  attachments: string;
  status: 'sent' | 'failed' | 'prepared'; to_addr: string; cc_addr: string; subject: string; body: string; error: string;
  sent_by_name: string | null; created_at: string;
}
export interface Notification { id: number; title: string; body: string; link: string; created_at: string; read_at: string | null }
export interface POConsignment {
  id: number; seq: number; bl_awb: string; vessel: string; qty_pct: number | null; eta: string | null; weight: string; arrived: boolean;
  etd: string | null; ship_date: string | null;
  clearance_id: number | null; clearance_ref: string | null; clearance_status: 'In Progress' | 'Cleared' | null;
}
export interface POClearance {
  id: number; ref: string; status: 'In Progress' | 'Cleared'; created_at: string; cleared_at: string | null;
  consignment_id: number | null; consignment_seq: number | null; bl_awb: string | null; assigned_to_name: string | null;
  total_steps: number; closed_steps: number; total_cost: number;
}

export interface Activity {
  id: number; seq: number; name: string; status: 'pending' | 'done' | 'na'; reference: string; amount: number | null;
  paid_on: string | null; payment_account_id: number | null; account_name: string | null;
  receipt_file_id: number | null; receipt_name: string | null; updated_by_name: string | null; updated_at: string;
}

export interface Clearance {
  id: number; ref: string; po_id: number; po_number: string; vendor: string; project_code: string; incoterms: string;
  is_partial: boolean; status: 'In Progress' | 'Cleared'; assigned_to: number | null; assigned_to_name: string | null;
  total_steps: number; closed_steps: number; total_cost: number; created_at: string; cleared_at: string | null;
  consignment_id: number | null; consignment_seq: number | null; consignment_total: number; bl_awb: string | null; vessel: string | null;
  qty_pct: number | null; consignment_eta: string | null; weight: string | null; arrived_at: string | null;
  activities?: Activity[]; siblings?: Clearance[];
}

export interface SO {
  id: number; so_number: string; customer: string; destination: string; incoterms: string; value: number; currency: string;
  ship_date: string | null; project_code: string; doc_status: 'Not Started' | 'In Progress' | 'Completed'; is_partial: boolean;
  days_left: number | null; consignment_count: number; shipped_count: number; total_steps: number; closed_steps: number; total_cost: number;
  consignments?: SOConsignment[]; activities?: Activity[]; documents?: Doc[];
}
export interface SOConsignment { id: number; seq: number; boe: string; carrier: string; qty_pct: number | null; dispatch_date: string | null; weight: string; shipped: boolean }

export interface PaymentAccount { id: number; name: string; type: string; direction: 'IMPORT' | 'EXPORT' | 'BOTH'; active: boolean }
export interface TaxCode { code: string; description: string; classification: 'IMPORT' | 'EXPORT' | 'LOCAL' }

export interface RfqRecipient {
  id: number; rfq_id: number; forwarder_id: number; name: string; email: string; quote_amount: number | null; quote_currency: string;
  transit_days: number | null; valid_until: string | null; quote_notes: string; quoted_at: string | null; awarded: boolean;
}
export interface Rfq {
  id: number; po_id: number; consignment_id: number | null; consignment_seq: number | null; status: 'Open' | 'Awarded' | 'Cancelled';
  mode: 'Sea' | 'Air' | 'Road'; origin: string; destination: string; cargo_ready_date: string | null; cargo_details: string; quote_due: string | null;
  packing_list_file_id: number | null; packing_name: string | null; booking_id: number | null; created_by_name: string | null; created_at: string;
  recipients: RfqRecipient[]; last_message: OutboundMessage | null; sent_count: number;
}
