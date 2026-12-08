export type Permission =
  | 'upload:create' | 'shipment:update' | 'documents:upload' | 'clearance:create' | 'clearance:record'
  | 'clearance:complete' | 'export:record' | 'export:complete' | 'reports:view' | 'settings:manage';

export interface Me { id: number; name: string; email: string; role: string; roleLabel: string; permissions: Permission[] }

export interface Doc { id: number; doc_type: string; created_at: string; file_id: number; original_name: string }

export interface PO {
  id: number; po_number: string; vendor: string; incoterms: string; value: number; currency: string;
  po_date: string | null; eta: string | null; project_code: string; tax_code: string;
  ship_status: 'Pending' | 'In Transit' | 'Partial' | 'Arrived'; is_partial: boolean;
  clearance_id: number | null; clearance_ref: string | null; clearance_status: 'Not Started' | 'In Progress' | 'Cleared';
  days_outstanding: number; consignment_count: number; arrived_count: number;
  consignments?: POConsignment[]; documents?: Doc[];
}
export interface POConsignment { id: number; seq: number; bl_awb: string; vessel: string; qty_pct: number | null; eta: string | null; weight: string; arrived: boolean }

export interface Activity {
  id: number; seq: number; name: string; status: 'pending' | 'done' | 'na'; reference: string; amount: number | null;
  paid_on: string | null; payment_account_id: number | null; account_name: string | null;
  receipt_file_id: number | null; receipt_name: string | null; updated_by_name: string | null; updated_at: string;
}

export interface Clearance {
  id: number; ref: string; po_id: number; po_number: string; vendor: string; project_code: string; incoterms: string;
  is_partial: boolean; status: 'In Progress' | 'Cleared'; assigned_to: number | null; assigned_to_name: string | null;
  total_steps: number; closed_steps: number; total_cost: number; created_at: string; cleared_at: string | null;
  activities?: Activity[];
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
