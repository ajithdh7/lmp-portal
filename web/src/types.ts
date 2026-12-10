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
  id: number; booking_id: number | null; notice_id: number | null; rfq_id: number | null; kind: 'booking_request' | 'supplier_link' | 'rfq' | 'customer_link'; method: 'lmp_email' | 'outlook';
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
  id: number; seq: number; name: string; status: 'pending' | 'done' | 'na'; reference: string; amount: number | null; so_consignment_id?: number | null;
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
  source?: 'PO' | 'FI'; fi_id?: number | null; consignment_qty?: number | null; invoice_ref?: string; invoice_amount?: number; fi_currency?: string; quantity?: number; uom?: string; agent_name?: string; pl_ref?: string;
}

export interface SO {
  id: number; so_number: string; customer: string; destination: string; incoterms: string; value: number; currency: string;
  ship_date: string | null; project_code: string; doc_status: 'Not Started' | 'In Progress' | 'Partially Completed' | 'Completed'; is_partial: boolean;
  days_left: number | null; consignment_count: number; shipped_count: number; total_steps: number; closed_steps: number; total_cost: number;
  consignments?: SOConsignment[]; activities?: Activity[]; documents?: Doc[];
  logistics_officer_id: number | null; logistics_officer_name?: string | null; bl_awb: string; vessel: string; booking_ref: string; forwarder_name: string;
  cutoff_date: string | null; etd: string | null; eta: string | null; insurance_ref: string; shipped: boolean;
  followup?: ExportFollowup; bookings?: (Booking & { insurance_ref: string })[]; rfqs?: Rfq[]; customer_links?: CustomerLink[]; messages?: OutboundMessage[];
}
export interface SOConsignment {
  id: number; seq: number; boe: string; carrier: string; qty_pct: number | null; dispatch_date: string | null; weight: string; shipped: boolean;
  bl_awb: string; vessel: string; booking_ref: string; forwarder_name: string; cutoff_date: string | null; etd: string | null; eta: string | null;
  doc_status: 'Not Started' | 'In Progress' | 'Completed'; completed_at: string | null;
}
export interface ExportUnit {
  so_id: number; so_number: string; customer: string; destination: string; project_code: string; ship_date: string | null; days_left: number | null;
  consignment_id: number | null; consignment_seq: number | null; consignment_total: number; doc_status: string; total_steps: number; closed_steps: number; total_cost: number;
}
export interface ExportRule {
  codes: string[]; label: string; freight: string; export_clearance: string; insurance: string; import_clearance: string; action: string; trigger: string;
  workflow: 'booking' | 'customer'; insurance_required: boolean; seller_import_clearance: boolean;
}
export interface ExportTarget {
  consignment_id: number | null; seq: number | null; state: string; label: string; tone: Tone; needs_action: boolean;
  due: string | null; days_to_due: number | null; preship: boolean; shipped: boolean; booking: Booking | null; link: CustomerLink | null;
}
export interface ExportFollowup {
  incoterm: string; rule: ExportRule | null; workflow: 'booking' | 'customer' | null; label: string; tone: Tone; state: string;
  needs_action: boolean; preship: boolean; targets: ExportTarget[];
}
export interface CustomerLink {
  id: number; so_id: number; consignment_id: number | null; consignment_seq?: number | null; token: string;
  status: 'Awaiting Customer' | 'Submitted' | 'Correction Requested' | 'Confirmed' | 'Revoked'; customer_email: string; expires_at: string;
  forwarder_name: string; forwarder_contact: string; booking_ref: string; mode: string; vessel: string; collection_date: string | null; cutoff_date: string | null;
  etd: string | null; eta: string | null; customer_note: string; submitted_at: string | null; review_note: string;
  files?: { link_id: number; doc_type: string; file_id: number; original_name: string; size_bytes: number }[]; last_message?: OutboundMessage | null;
}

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

export interface FreeIssue {
  id: number; fi_number: string; project_code: string; customer: string; invoice_ref: string; invoice_amount: number; currency: string;
  incoterms: string; pl_ref: string; uom: string; quantity: number; origin: string; destination: string; ref: string; agent_name: string; notes: string;
  ship_status: 'Pending' | 'In Transit' | 'Partial' | 'Arrived'; is_partial: boolean; bl_awb: string; eta: string | null; arrived_at: string | null; days_to_eta: number | null;
  created_by_name: string | null; created_at: string; doc_count: number;
  clearance_id: number | null; clearance_ref: string | null; clearance_status: 'Not Started' | 'In Progress' | 'Partially Cleared' | 'Cleared';
  total_steps: number; closed_steps: number; total_cost: number; clearance_count: number; cleared_count: number; ready_to_clear: number;
  consignment_count: number; arrived_count: number; consigned_qty: number;
  consignments?: FIConsignment[]; clearances?: FIClearance[];
  documents?: Doc[]; doc_types?: string[];
}
export interface FIConsignment {
  id: number; seq: number; quantity: number | null; bl_awb: string; vessel: string; etd: string | null; eta: string | null; weight: string;
  arrived: boolean; arrived_at: string | null; days_to_eta: number | null; clearance_id: number | null; clearance_ref: string | null; clearance_status: string | null;
}
export interface FIClearance {
  id: number; ref: string; status: string; created_at: string; cleared_at: string | null; consignment_seq: number | null; bl_awb: string | null;
  assigned_to_name: string | null; total_steps: number; closed_steps: number; next_activity: string | null; total_cost: number;
}
