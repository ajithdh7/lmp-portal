import ExcelJS from 'exceljs';
import { parse as parseCsv } from 'csv-parse/sync';

/**
 * Reads a SAP Business One PO or SO export (.csv or .xlsx) and turns it into documents.
 *
 * Column headers are matched case-insensitively, ignoring spaces, underscores and punctuation,
 * so both SAP field names (DocNum, CardName, DocTotal, TaxCode, Project...) and friendly names
 * (PO Number, Vendor, Value...) work. One row per document is a full shipment; several rows with
 * the same document number (or a consignment number / U_Partial = Y) make a partial shipment,
 * one consignment per row.
 */

export type RawRow = Record<string, unknown>;
export type TradeClass = 'IMPORT' | 'EXPORT' | 'LOCAL';

export interface ParsedConsignment {
  seq: number;
  blAwb: string; // BL/AWB for imports, BOE for exports
  vessel: string; // vessel for imports, carrier for exports
  qtyPct: number | null;
  date: string | null; // ETA for imports, dispatch date for exports
  weight: string;
}

export interface ParsedDoc {
  number: string;
  partner: string;
  incoterms: string;
  value: number;
  currency: string;
  docDate: string | null;
  dueDate: string | null;
  projectCode: string;
  taxCode: string;
  destination: string;
  partial: boolean;
  consignments: ParsedConsignment[];
}

export interface ParseResult {
  docs: ParsedDoc[];
  local: string[];
  skipped: { number: string; reason: string }[];
}

const ALIASES: Record<string, string[]> = {
  number: ['docnum', 'docnumber', 'documentnumber', 'docno', 'ponumber', 'pono', 'sonumber', 'sono', 'ordernumber'],
  partner: ['cardname', 'vendor', 'vendorname', 'supplier', 'customer', 'customername', 'businesspartner', 'bpname'],
  incoterms: ['incoterms', 'incoterm', 'uincoterms', 'uincoterm'],
  value: ['doctotal', 'total', 'value', 'amount', 'povalue', 'sovalue', 'doctotalfc'],
  currency: ['doccur', 'currency', 'curr'],
  docDate: ['docdate', 'podate', 'sodate', 'postingdate', 'documentdate'],
  dueDate: ['docduedate', 'duedate', 'eta', 'deliverydate', 'shipdate', 'requiredshipdate', 'expecteddelivery'],
  projectCode: ['project', 'projectcode', 'prjcode', 'uproject'],
  taxCode: ['taxcode', 'vatgroup', 'vatcode', 'tax'],
  lmpType: ['ulmptype', 'lmptype', 'utradetype', 'tradetype'],
  destination: ['destination', 'udestination', 'country', 'shiptocountry', 'destinationcountry'],
  partialFlag: ['upartial', 'partial', 'partialshipment'],
  consNo: ['uconsno', 'uconsignment', 'consignment', 'consignmentno', 'consignmentnumber', 'shipmentno', 'lot'],
  blAwb: ['ubl', 'bl', 'awb', 'blawb', 'billoflading', 'uboe', 'boe', 'exportboe'],
  vessel: ['uvessel', 'vessel', 'ucarrier', 'carrier', 'flight'],
  qtyPct: ['uqtypct', 'qtypct', 'qty', 'quantitypct', 'percent', 'share'],
  consDate: ['uconseta', 'conseta', 'consignmenteta', 'udispatchdate', 'dispatchdate', 'consignmentdate'],
  weight: ['uweight', 'weight', 'grossweight'],
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function headerMap(headers: string[]) {
  const map: Partial<Record<keyof typeof ALIASES, string>> = {};
  for (const h of headers) {
    const n = norm(h);
    for (const [field, aliases] of Object.entries(ALIASES)) {
      if (!map[field] && aliases.includes(n)) map[field] = h;
    }
  }
  return map;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());

export function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = str(v).replace(/[^0-9.\-]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Accepts Date objects, Excel serials, YYYY-MM-DD, and DD/MM/YYYY or DD.MM.YYYY (UAE order). */
export function toDate(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
  }
  const s = str(v);
  if (!s) return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  return null;
}

function iso(y: number, mo: number, d: number) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export async function readRows(buffer: Buffer, fileName: string): Promise<RawRow[]> {
  const ext = fileName.toLowerCase().split('.').pop();
  if (ext === 'csv' || ext === 'txt') {
    const text = buffer.toString('utf8').replace(/^﻿/, '');
    const delimiter = (text.split('\n')[0].match(/;/g)?.length ?? 0) > (text.split('\n')[0].match(/,/g)?.length ?? 0) ? ';' : ',';
    return parseCsv(text, { columns: true, skip_empty_lines: true, trim: true, delimiter, relax_column_count: true });
  }
  if (ext === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) return [];
    const headers: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => (headers[col] = str(cell.text)));
    const rows: RawRow[] = [];
    ws.eachRow((row, idx) => {
      if (idx === 1) return;
      const obj: RawRow = {};
      let any = false;
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        const h = headers[col];
        if (!h) return;
        let v = cell.value as unknown;
        if (v && typeof v === 'object' && !(v instanceof Date)) {
          v = 'result' in v ? (v as { result: unknown }).result : 'text' in v ? (v as { text: unknown }).text : cell.text;
        }
        obj[h] = v;
        if (str(v)) any = true;
      });
      if (any) rows.push(obj);
    });
    return rows;
  }
  throw new Error('Unsupported file type. Upload a .csv or .xlsx file (save .xls files as .xlsx first).');
}

/**
 * Groups rows into documents and classifies them.
 * `wanted` is IMPORT for a PO file and EXPORT for an SO file. A U_LMPType UDF column, when filled,
 * overrides the tax code mapping.
 */
export function classify(rows: RawRow[], taxCodes: Map<string, TradeClass>, wanted: 'IMPORT' | 'EXPORT'): ParseResult {
  const result: ParseResult = { docs: [], local: [], skipped: [] };
  if (rows.length === 0) return result;
  const cols = headerMap(Object.keys(Object.assign({}, ...rows)));
  if (!cols.number) throw new Error('No document number column found. Expected a column such as DocNum, PO Number or SO Number.');
  const get = (row: RawRow, field: keyof typeof ALIASES) => (cols[field] ? row[cols[field]!] : undefined);

  const groups = new Map<string, RawRow[]>();
  for (const row of rows) {
    const num = str(get(row, 'number'));
    if (!num) continue;
    if (!groups.has(num)) groups.set(num, []);
    groups.get(num)!.push(row);
  }

  for (const [number, group] of groups) {
    const first = group[0];
    const taxCode = str(get(first, 'taxCode')).toUpperCase();
    const udf = str(get(first, 'lmpType')).toUpperCase();
    const cls: TradeClass | undefined = ['IMPORT', 'EXPORT', 'LOCAL'].includes(udf) ? (udf as TradeClass) : taxCodes.get(taxCode);

    if (!cls) {
      result.skipped.push({ number, reason: taxCode ? `Tax code ${taxCode} is not mapped in Settings` : 'No tax code' });
      continue;
    }
    if (cls === 'LOCAL') {
      result.local.push(number);
      continue;
    }
    if (cls !== wanted) {
      result.skipped.push({
        number,
        reason: wanted === 'IMPORT' ? 'Export tax code on a PO file; upload it in the SO file' : 'Import tax code on an SO file; upload it in the PO file',
      });
      continue;
    }

    const partner = str(get(first, 'partner'));
    if (!partner) {
      result.skipped.push({ number, reason: 'Vendor / customer name is empty' });
      continue;
    }

    const flagged = group.some((r) => ['y', 'yes', 'true', '1'].includes(str(get(r, 'partialFlag')).toLowerCase()));
    const hasConsNo = group.some((r) => str(get(r, 'consNo')) !== '');
    const partial = group.length > 1 || flagged || hasConsNo;

    const consignments: ParsedConsignment[] = partial
      ? group.map((r, i) => ({
          seq: toNumber(get(r, 'consNo')) ?? i + 1,
          blAwb: str(get(r, 'blAwb')),
          vessel: str(get(r, 'vessel')),
          qtyPct: toNumber(get(r, 'qtyPct')),
          date: toDate(get(r, 'consDate')) ?? toDate(get(r, 'dueDate')),
          weight: str(get(r, 'weight')),
        }))
      : [];
    const seqs = new Set(consignments.map((c) => c.seq));
    if (seqs.size !== consignments.length) consignments.forEach((c, i) => (c.seq = i + 1));

    result.docs.push({
      number,
      partner,
      incoterms: str(get(first, 'incoterms')).toUpperCase(),
      value: toNumber(get(first, 'value')) ?? 0,
      currency: str(get(first, 'currency')).toUpperCase() || 'AED',
      docDate: toDate(get(first, 'docDate')),
      dueDate: toDate(get(first, 'dueDate')),
      projectCode: str(get(first, 'projectCode')),
      taxCode,
      destination: str(get(first, 'destination')),
      partial,
      consignments,
    });
  }
  return result;
}
