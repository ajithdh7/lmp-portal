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
  consignments?: POConsignment[]; clearances?: POClearance[]; documents?: Doc[];
}
export interface POConsignment {
  id: number; seq: number; bl_awb: string; vessel: string; qty_pct: number | null; eta: string | null; weight: string; arrived: boolean;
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
