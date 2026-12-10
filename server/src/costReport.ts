import ExcelJS from 'exceljs';
import { z } from 'zod';
import { query } from './db.js';
import { FI_BASE } from './routes/freeIssues.js';

/** Cost report: every paid activity (import clearance or export SO) as one cost line, rolled up any way the user asks. */

export const CATEGORY: Record<string, string> = {
  'Freight Invoice': 'Freight',
  'DO Payment': 'Port & DO', 'Port Charges': 'Port & DO',
  'BOE (Customs Declaration)': 'Customs & duty', 'BOE (Export Declaration)': 'Customs & duty', 'Duty Deposit': 'Customs & duty', 'MOFA / Duty Exemption': 'Customs & duty',
  'Certificate of Origin': 'Certificates', 'GCC Certificate': 'Certificates',
};
export const CATEGORIES = ['Freight', 'Port & DO', 'Customs & duty', 'Certificates', 'Other'];
const cat = (name: string) => CATEGORY[name] ?? 'Other';

export const DIMENSIONS = {
  project: 'Project', partner: 'Vendor / customer', category: 'Cost category', activity: 'Activity', account: 'Payment account',
  incoterm: 'Incoterm', month: 'Month', direction: 'Import / free issue / export', officer: 'Logistics Officer', order: 'PO / SO',
} as const;
export type Dim = keyof typeof DIMENSIONS;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const CostFilters = z.object({
  from: date.optional().or(z.literal('')).transform((v) => v || undefined),
  to: date.optional().or(z.literal('')).transform((v) => v || undefined),
  direction: z.enum(['all', 'IMPORT', 'FREE_ISSUE', 'EXPORT']).optional().default('all'),
  basis: z.enum(['incurred', 'posted']).optional().default('incurred'),
  project: z.string().trim().max(40).optional().default(''),
  partner: z.string().trim().max(120).optional().default(''),
  category: z.string().trim().max(40).optional().default(''),
  account: z.string().trim().max(80).optional().default(''),
  incoterm: z.string().trim().max(10).optional().default(''),
  q: z.string().trim().max(60).optional().default(''),
});
export type CostFilters = z.infer<typeof CostFilters>;

export interface CostLine {
  id: number; date: string; direction: 'IMPORT' | 'EXPORT'; source: 'PO' | 'FI' | 'SO'; order_id: number; order_number: string; partner: string; project: string;
  incoterm: string; officer: string | null; consignment: number | null; ref: string; ref_id: number; ref_status: string; activity: string; category: string;
  account: string; reference: string; amount: number; posted: boolean; order_value: number | null; currency: string;
}

/** Import (POs), Free issue (customer-supplied lines) or Export (SOs). */
export const tradeOf = (l: CostLine) => (l.source === 'FI' ? 'Free issue' : l.direction === 'IMPORT' ? 'Import' : 'Export');
const SRC: Record<string, string> = { IMPORT: 'PO', FREE_ISSUE: 'FI', EXPORT: 'SO' };

const iso = (d: Date | string | null) => (d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) : '');

export async function loadLines(f: CostFilters): Promise<CostLine[]> {
  const rows = await query(`
    SELECT a.id, COALESCE(a.paid_on, cp.posted_at::date, a.updated_at::date) AS date, 'IMPORT' AS direction, 'PO' AS source, p.id AS order_id, p.po_number AS order_number,
      p.vendor AS partner, p.project_code AS project, COALESCE(p.incoterms, '') AS incoterm, u.name AS officer, pc.seq AS consignment,
      c.ref, c.id AS ref_id, c.status AS ref_status, a.name AS activity, COALESCE(pa.name, 'Unassigned') AS account, COALESCE(a.reference, '') AS reference,
      a.amount::float AS amount, cp.id IS NOT NULL AS posted, p.value::float AS order_value, COALESCE(p.currency, 'AED') AS currency
    FROM activities a JOIN clearances c ON c.id = a.clearance_id JOIN purchase_orders p ON p.id = c.po_id
    LEFT JOIN po_consignments pc ON pc.id = c.consignment_id LEFT JOIN users u ON u.id = p.logistics_officer_id
    LEFT JOIN payment_accounts pa ON pa.id = a.payment_account_id LEFT JOIN cost_postings cp ON cp.activity_id = a.id
    WHERE a.status = 'done' AND COALESCE(a.amount, 0) > 0
    UNION ALL
    SELECT a.id, COALESCE(a.paid_on, cp.posted_at::date, a.updated_at::date), 'IMPORT', 'FI', fi.id, fi.fi_number, fi.customer, fi.project_code, fi.incoterms, u.name, fc.seq,
      c.ref, c.id, c.status, a.name, COALESCE(pa.name, 'Unassigned'), COALESCE(a.reference, ''), a.amount::float, cp.id IS NOT NULL, fi.invoice_amount::float, fi.currency
    FROM activities a JOIN clearances c ON c.id = a.clearance_id JOIN free_issues fi ON fi.id = c.fi_id LEFT JOIN fi_consignments fc ON fc.id = c.fi_consignment_id LEFT JOIN users u ON u.id = fi.created_by
    LEFT JOIN payment_accounts pa ON pa.id = a.payment_account_id LEFT JOIN cost_postings cp ON cp.activity_id = a.id
    WHERE a.status = 'done' AND COALESCE(a.amount, 0) > 0
    UNION ALL
    SELECT a.id, COALESCE(a.paid_on, cp.posted_at::date, a.updated_at::date), 'EXPORT', 'SO', s.id, s.so_number, s.customer, s.project_code, COALESCE(s.incoterms, ''), lo.name, sc.seq,
      s.so_number || COALESCE('/C' || sc.seq, ''), s.id, COALESCE(sc.doc_status, s.doc_status), a.name, COALESCE(pa.name, 'Unassigned'), COALESCE(a.reference, ''), a.amount::float, cp.id IS NOT NULL, s.value::float, COALESCE(s.currency, 'AED')
    FROM activities a JOIN sales_orders s ON s.id = a.so_id LEFT JOIN so_consignments sc ON sc.id = a.so_consignment_id LEFT JOIN users lo ON lo.id = s.logistics_officer_id
    LEFT JOIN payment_accounts pa ON pa.id = a.payment_account_id LEFT JOIN cost_postings cp ON cp.activity_id = a.id
    WHERE a.status = 'done' AND COALESCE(a.amount, 0) > 0
    ORDER BY 2, 1`);
  const q = f.q.toLowerCase();
  return rows
    .map((r: any) => ({ ...r, date: iso(r.date), category: cat(r.activity) }) as CostLine)
    .filter((r) =>
      (!f.from || r.date >= f.from) && (!f.to || r.date <= f.to) &&
      (f.direction === 'all' || r.source === SRC[f.direction]) && (f.basis === 'incurred' || r.posted) &&
      (!f.project || r.project === f.project) && (!f.partner || r.partner === f.partner) && (!f.category || r.category === f.category) &&
      (!f.account || r.account === f.account) && (!f.incoterm || r.incoterm.toUpperCase() === f.incoterm.toUpperCase()) &&
      (!q || `${r.order_number} ${r.ref} ${r.partner} ${r.reference}`.toLowerCase().includes(q)));
}

const keyOf = (l: CostLine, d: Dim): string => {
  switch (d) {
    case 'project': return l.project || '—';
    case 'partner': return l.partner;
    case 'category': return l.category;
    case 'activity': return l.activity;
    case 'account': return l.account;
    case 'incoterm': return l.incoterm || 'Not set';
    case 'month': return l.date.slice(0, 7);
    case 'direction': return tradeOf(l);
    case 'officer': return l.officer || (l.direction === 'EXPORT' ? 'Export (no LO)' : 'Unassigned');
    case 'order': return l.order_number;
  }
};

export function group(lines: CostLine[], d: Dim) {
  const total = lines.reduce((s, l) => s + l.amount, 0) || 1;
  const m = new Map<string, { key: string; amount: number; import: number; free_issue: number; export: number; lines: number; orders: Set<string>; posted: number }>();
  for (const l of lines) {
    const k = keyOf(l, d);
    const g = m.get(k) ?? { key: k, amount: 0, import: 0, free_issue: 0, export: 0, lines: 0, orders: new Set(), posted: 0 };
    g.amount += l.amount; g[l.source === 'FI' ? 'free_issue' : l.source === 'PO' ? 'import' : 'export'] += l.amount; g.lines++; g.orders.add(l.order_number); if (l.posted) g.posted += l.amount;
    m.set(k, g);
  }
  const out = [...m.values()].map((g) => ({ key: g.key, amount: g.amount, import: g.import, free_issue: g.free_issue, export: g.export, lines: g.lines, orders: g.orders.size,
    per_order: g.amount / g.orders.size, share: g.amount / total, posted: g.posted }));
  return d === 'month' ? out.sort((a, b) => a.key.localeCompare(b.key)) : out.sort((a, b) => b.amount - a.amount);
}

export async function rollup(lines: CostLine[]) {
  // Every order with cost lines, plus its clearances/consignments, value and cost split by category.
  const m = new Map<string, any>();
  for (const l of lines) {
    const k = l.source + l.order_id;
    const r = m.get(k) ?? { type: l.source, id: l.order_id, order_number: l.order_number, partner: l.partner, project: l.project,
      incoterm: l.incoterm, officer: l.officer, order_value: l.currency === 'AED' ? l.order_value : null, currency: l.currency,
      refs: new Set<string>(), statuses: new Set<string>(), cats: Object.fromEntries(CATEGORIES.map((c) => [c, 0])), total: 0, posted: 0, lines: 0, first: l.date, last: l.date };
    r.refs.add(l.ref); r.statuses.add(l.ref_status); r.cats[l.category] += l.amount; r.total += l.amount; if (l.posted) r.posted += l.amount; r.lines++;
    if (l.date < r.first) r.first = l.date; if (l.date > r.last) r.last = l.date;
    m.set(k, r);
  }
  return [...m.values()].map((r) => ({
    ...r, refs: [...r.refs], clearances: r.type !== 'SO' ? r.refs.size : null,
    status: r.type !== 'SO' ? ([...r.statuses].every((s) => s === 'Cleared') ? 'Cleared' : [...r.statuses].some((s) => s === 'Cleared') ? 'Partially Cleared' : 'In Progress') : [...r.statuses][0],
    statuses: undefined, cost_pct: r.order_value ? r.total / r.order_value : null, unposted: r.total - r.posted,
  })).sort((a, b) => b.total - a.total);
}

const fmtAed = (n: number) => `AED ${Math.round(n).toLocaleString('en-US')}`;
const pctS = (x: number) => `${Math.round(x * 100)}%`;

export function insights(lines: CostLine[], roll: any[], prevTotal: number | null) {
  const out: { tone: 'info' | 'good' | 'warn'; text: string }[] = [];
  const total = lines.reduce((s, l) => s + l.amount, 0);
  if (!total) return out;
  const cats = group(lines, 'category');
  if (cats[0]) out.push({ tone: 'info', text: `${cats[0].key} is the biggest cost driver at ${pctS(cats[0].share)} of spend (${fmtAed(cats[0].amount)}).` });
  const proj = group(lines, 'project');
  if (proj.length > 1) out.push({ tone: proj[0].share > 0.4 ? 'warn' : 'info', text: `${proj[0].key} carries ${pctS(proj[0].share)} of logistics cost across ${proj[0].orders} order${proj[0].orders === 1 ? '' : 's'}${proj[0].share > 0.4 ? ', a heavy concentration on one project' : ''}.` });
  const imp = lines.filter((l) => l.source === 'PO').reduce((s, l) => s + l.amount, 0);
  const fiCost = lines.filter((l) => l.source === 'FI').reduce((s, l) => s + l.amount, 0);
  const exp = total - imp - fiCost;
  const pos = roll.filter((r) => r.type === 'PO'), sos = roll.filter((r) => r.type === 'SO'), fis = roll.filter((r) => r.type === 'FI');
  if (pos.length && sos.length) out.push({ tone: 'info', text: `An import PO costs ${fmtAed(imp / pos.length)} to bring in on average; an export SO costs ${fmtAed(exp / sos.length)} to ship.` });
  if (fis.length) {
    const fiV = fis.filter((r) => r.cost_pct !== null);
    const ratio = fiV.length ? fiV.reduce((s, r) => s + r.total, 0) / fiV.reduce((s, r) => s + r.order_value, 0) : null;
    out.push({ tone: 'info', text: `Free issue material cost ${fmtAed(fiCost)} to clear across ${fis.length} line${fis.length === 1 ? '' : 's'} (${pctS(fiCost / total)} of spend), ${fmtAed(fiCost / fis.length)} per line${ratio !== null ? `, or ${(ratio * 100).toFixed(1)}% of the customer's invoice value` : ''}. Fabtech pays to clear goods it did not buy, so this is worth recovering from the customer where the contract allows.` });
  }
  const ratio = roll.filter((r) => r.cost_pct !== null);
  if (ratio.length) {
    const tv = ratio.reduce((s, r) => s + r.order_value, 0), tc = ratio.reduce((s, r) => s + r.total, 0);
    const worst = [...ratio].sort((a, b) => b.cost_pct - a.cost_pct)[0];
    out.push({ tone: 'info', text: `Logistics cost is ${(tc / tv * 100).toFixed(1)}% of order value overall.` });
    if (worst.cost_pct > (tc / tv) * 1.5) out.push({ tone: 'warn', text: `${worst.order_number} (${worst.partner}) is the costliest relative to value at ${(worst.cost_pct * 100).toFixed(1)}%, well above the ${(tc / tv * 100).toFixed(1)}% average.` });
  }
  const unposted = total - lines.filter((l) => l.posted).reduce((s, l) => s + l.amount, 0);
  if (unposted > 0) out.push({ tone: 'warn', text: `${fmtAed(unposted)} is paid but not yet posted to projects: it posts when the clearance is Cleared or the export is Completed.` });
  if (prevTotal !== null && prevTotal > 0) {
    const ch = (total - prevTotal) / prevTotal;
    out.push({ tone: ch > 0.1 ? 'warn' : ch < -0.1 ? 'good' : 'info', text: `Spend is ${ch >= 0 ? 'up' : 'down'} ${pctS(Math.abs(ch))} on the previous period of the same length (${fmtAed(prevTotal)}).` });
  }
  const acc = group(lines, 'account');
  if (acc[0]) out.push({ tone: 'info', text: `${acc[0].key} settled ${pctS(acc[0].share)} of payments by value.` });
  return out;
}

export async function report(f: CostFilters) {
  const all = await loadLines({ ...f, from: undefined, to: undefined });
  const lines = all.filter((l) => (!f.from || l.date >= f.from) && (!f.to || l.date <= f.to));
  let prevTotal: number | null = null;
  if (f.from) {
    const to = f.to ?? new Date().toISOString().slice(0, 10);
    const len = Date.parse(to) - Date.parse(f.from) + 864e5;
    const pFrom = new Date(Date.parse(f.from) - len).toISOString().slice(0, 10);
    prevTotal = all.filter((l) => l.date >= pFrom && l.date < f.from!).reduce((s, l) => s + l.amount, 0);
  }
  const roll = await rollup(lines);
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const imp = lines.filter((l) => l.source === 'PO').reduce((s, l) => s + l.amount, 0);
  const fiCost = lines.filter((l) => l.source === 'FI').reduce((s, l) => s + l.amount, 0);
  const posted = lines.filter((l) => l.posted).reduce((s, l) => s + l.amount, 0);
  const valued = roll.filter((r) => r.cost_pct !== null);
  const clr = await query(`SELECT round(avg(EXTRACT(EPOCH FROM (cleared_at - created_at)) / 86400)::numeric, 1)::float AS d FROM clearances
    WHERE status = 'Cleared' ${f.direction === 'FREE_ISSUE' ? 'AND fi_id IS NOT NULL' : f.direction === 'IMPORT' ? 'AND fi_id IS NULL' : ''}
      AND ($1::date IS NULL OR cleared_at >= $1::date) AND ($2::date IS NULL OR cleared_at < $2::date + 1)`, [f.from ?? null, f.to ?? null]);
  // Options for the filter lists come from all lines, so a filter never hides its own choices.
  const opts = (fn: (l: CostLine) => string) => [...new Set(all.map(fn).filter(Boolean))].sort();
  return {
    kpis: {
      total, import: imp, free_issue: fiCost, export: total - imp - fiCost, posted, fis: roll.filter((r) => r.type === 'FI').length,
      avg_fi: roll.some((r) => r.type === 'FI') ? fiCost / roll.filter((r) => r.type === 'FI').length : null, unposted: total - posted, prev_total: prevTotal,
      pos: roll.filter((r) => r.type === 'PO').length, sos: roll.filter((r) => r.type === 'SO').length, lines: lines.length,
      avg_po: roll.some((r) => r.type === 'PO') ? imp / roll.filter((r) => r.type === 'PO').length : null,
      avg_so: roll.some((r) => r.type === 'SO') ? (total - imp - fiCost) / roll.filter((r) => r.type === 'SO').length : null,
      cost_ratio: valued.length ? valued.reduce((s, r) => s + r.total, 0) / valued.reduce((s, r) => s + r.order_value, 0) : null,
      avg_days_to_clear: clr[0]?.d ?? null,
    },
    insights: insights(lines, roll, prevTotal),
    free_issue: f.direction === 'all' || f.direction === 'FREE_ISSUE' ? await freeIssueSection(f, lines, roll) : null,
    groups: Object.fromEntries((Object.keys(DIMENSIONS) as Dim[]).filter((d) => d !== 'order').map((d) => [d, group(lines, d)])),
    rollup: roll, lines,
    options: { projects: opts((l) => l.project), partners: opts((l) => l.partner), categories: CATEGORIES.filter((c) => all.some((l) => l.category === c)),
      accounts: opts((l) => l.account), incoterms: opts((l) => l.incoterm.toUpperCase()), dimensions: DIMENSIONS },
  };
}

/** Free issue material: every keyed-in line (with or without cost yet), its clearance progress and what it cost to clear. */
async function freeIssueSection(f: CostFilters, lines: CostLine[], roll: any[]) {
  const all = await query(`SELECT x.* FROM (${FI_BASE}) x WHERE ($1 = '' OR x.project_code = $1) AND ($2 = '' OR x.customer = $2) ORDER BY x.created_at DESC`, [f.project, f.partner]);
  const fl = lines.filter((l) => l.source === 'FI');
  const cost = new Map(roll.filter((r) => r.type === 'FI').map((r) => [r.id, r]));
  const value: Record<string, number> = {};
  for (const x of all) value[x.currency] = (value[x.currency] ?? 0) + Number(x.invoice_amount);
  const status = ['Not Started', 'In Progress', 'Partially Cleared', 'Cleared'].map((st) => ({ status: st, count: all.filter((x) => x.clearance_status === st).length }));
  const clr = await query(`SELECT round(avg(EXTRACT(EPOCH FROM (cleared_at - created_at)) / 86400)::numeric, 1)::float AS d FROM clearances
    WHERE fi_id IS NOT NULL AND status = 'Cleared' AND ($1::date IS NULL OR cleared_at >= $1::date) AND ($2::date IS NULL OR cleared_at < $2::date + 1)`, [f.from ?? null, f.to ?? null]);
  return {
    lines: all.length, partial: all.filter((x) => x.is_partial).length, consignments: all.reduce((t, x) => t + x.consignment_count, 0),
    clearances: all.reduce((t, x) => t + x.clearance_count, 0), status, value: Object.entries(value).map(([currency, amount]) => ({ currency, amount })).sort((a, b) => b.amount - a.amount),
    cost: fl.reduce((t, l) => t + l.amount, 0), avg_days_to_clear: clr[0]?.d ?? null,
    by_customer: group(fl, 'partner'), by_category: group(fl, 'category'), by_project: group(fl, 'project'),
    rows: all.map((x) => {
      const c: any = cost.get(x.id);
      return { id: x.id, fi_number: x.fi_number, customer: x.customer, project: x.project_code, agent: x.agent_name, invoice_ref: x.invoice_ref, invoice_amount: Number(x.invoice_amount),
        currency: x.currency, quantity: Number(x.quantity), uom: x.uom, consignments: x.consignment_count, clearances: x.clearance_count, cleared: x.cleared_count,
        status: x.clearance_status, ship_status: x.ship_status, refs: c?.refs ?? [], cost: c?.total ?? 0, cost_pct: x.currency === 'AED' && Number(x.invoice_amount) > 0 && c ? c.total / Number(x.invoice_amount) : null };
    }),
  };
}

// ---------- Excel workbook ----------
const NAVY = 'FF13223D', SOFT = 'FFEEF2F6', AED_FMT = '#,##0.00;[Red]-#,##0.00', PCT = '0.0%';

function sheet(wb: ExcelJS.Workbook, name: string, cols: { header: string; key: string; width: number; fmt?: string }[], rows: any[], totals?: Record<string, any>) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.fmt ? { numFmt: c.fmt } : {} }));
  const h = ws.getRow(1);
  h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }; h.height = 20; h.alignment = { vertical: 'middle' };
  rows.forEach((r) => ws.addRow(r));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  if (totals && rows.length) {
    const t = ws.addRow(totals);
    t.font = { bold: true }; t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SOFT } };
    t.border = { top: { style: 'thin' } };
  }
  return ws;
}
const safe = (v: unknown) => (typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v);
const clean = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, safe(v)]));

export async function workbook(f: CostFilters, data: Awaited<ReturnType<typeof report>>, by: string) {
  const wb = new ExcelJS.Workbook();
  wb.creator = by; wb.created = new Date();
  const k = data.kpis;
  // Summary
  const s = wb.addWorksheet('Summary');
  s.columns = [{ width: 34 }, { width: 26 }, { width: 70 }];
  s.addRow(['Fabtech Engineering LLC: logistics cost report']).font = { bold: true, size: 15, color: { argb: NAVY } };
  s.addRow([`Generated ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dubai' })} (Dubai) by ${by}`]).font = { italic: true, color: { argb: 'FF5C687B' } };
  s.addRow([]);
  const filt = [['Period', `${f.from ?? 'start'} to ${f.to ?? 'today'}`], ['Function', ({ all: 'Import, free issue and export', IMPORT: 'Import', FREE_ISSUE: 'Free issue', EXPORT: 'Export' } as const)[f.direction]], ['Cost basis', f.basis === 'posted' ? 'Posted to projects only' : 'All paid costs (incurred)'],
    ['Project', f.project || 'All'], ['Vendor / customer', f.partner || 'All'], ['Cost category', f.category || 'All'], ['Payment account', f.account || 'All'], ['Incoterm', f.incoterm || 'All']];
  s.addRow(['Filters']).font = { bold: true };
  filt.forEach((r) => s.addRow(r));
  s.addRow([]);
  s.addRow(['Key figures']).font = { bold: true };
  const kv: [string, number | string | null, string?][] = [['Total logistics cost (AED)', k.total, AED_FMT], ['Import cost (AED)', k.import, AED_FMT], ['Free issue cost (AED)', k.free_issue, AED_FMT], ['Export cost (AED)', k.export, AED_FMT],
    ['Posted to projects (AED)', k.posted, AED_FMT], ['Paid, not yet posted (AED)', k.unposted, AED_FMT], ['Import POs with cost', k.pos], ['Free issue lines with cost', k.fis], ['Export SOs with cost', k.sos],
    ['Average cost per PO (AED)', k.avg_po, AED_FMT], ['Average cost per SO (AED)', k.avg_so, AED_FMT], ['Average cost per free issue line (AED)', k.avg_fi, AED_FMT], ['Cost as % of order value', k.cost_ratio, PCT], ['Average days to clear', k.avg_days_to_clear]];
  for (const [l, v, fmt] of kv) { const r = s.addRow([l, v ?? '—']); if (fmt && typeof v === 'number') r.getCell(2).numFmt = fmt; }
  s.addRow([]);
  s.addRow(['What the numbers say']).font = { bold: true };
  data.insights.forEach((i) => { const r = s.addRow(['•', '', i.text]); s.mergeCells(`B${r.number}:C${r.number}`); r.getCell(2).value = i.text; r.getCell(2).alignment = { wrapText: true }; });

  const catCols = CATEGORIES.map((c) => ({ header: `${c} (AED)`, key: `c_${c}`, width: 16, fmt: AED_FMT }));
  const roll = data.rollup;
  sheet(wb, 'PO-SO roll-up', [
    { header: 'Type', key: 'type', width: 6 }, { header: 'PO / SO', key: 'order_number', width: 16 }, { header: 'Vendor / customer', key: 'partner', width: 26 },
    { header: 'Project', key: 'project', width: 10 }, { header: 'Incoterm', key: 'incoterm', width: 9 }, { header: 'Logistics Officer', key: 'officer', width: 16 },
    { header: 'Clearances / refs', key: 'refs', width: 26 }, { header: 'Status', key: 'status', width: 16 }, { header: 'Order value (AED)', key: 'order_value', width: 16, fmt: AED_FMT },
    ...catCols, { header: 'Total cost (AED)', key: 'total', width: 16, fmt: AED_FMT }, { header: 'Cost % of value', key: 'cost_pct', width: 12, fmt: PCT },
    { header: 'Posted (AED)', key: 'posted', width: 14, fmt: AED_FMT }, { header: 'Not posted (AED)', key: 'unposted', width: 14, fmt: AED_FMT },
    { header: 'First payment', key: 'first', width: 12 }, { header: 'Last payment', key: 'last', width: 12 }, { header: 'Cost lines', key: 'lines', width: 9 },
  ], roll.map((r) => clean({ ...r, refs: r.refs.join(', '), ...Object.fromEntries(CATEGORIES.map((c) => [`c_${c}`, r.cats[c]])) })),
  { order_number: 'Total', ...Object.fromEntries(CATEGORIES.map((c) => [`c_${c}`, roll.reduce((s, r) => s + r.cats[c], 0)])), total: k.total, posted: k.posted, unposted: k.unposted, lines: k.lines,
    order_value: roll.reduce((s, r) => s + (r.order_value ?? 0), 0) || null, cost_pct: k.cost_ratio });

  const gcols = (first: string) => [{ header: first, key: 'key', width: 28 }, { header: 'Total (AED)', key: 'amount', width: 16, fmt: AED_FMT }, { header: 'Share', key: 'share', width: 9, fmt: PCT },
    { header: 'Import (AED)', key: 'import', width: 15, fmt: AED_FMT }, { header: 'Free issue (AED)', key: 'free_issue', width: 15, fmt: AED_FMT }, { header: 'Export (AED)', key: 'export', width: 15, fmt: AED_FMT }, { header: 'Orders', key: 'orders', width: 8 },
    { header: 'Avg per order (AED)', key: 'per_order', width: 17, fmt: AED_FMT }, { header: 'Cost lines', key: 'lines', width: 10 }, { header: 'Posted (AED)', key: 'posted', width: 15, fmt: AED_FMT }];
  for (const [d, title] of [['project', 'By project'], ['category', 'By cost category'], ['activity', 'By activity'], ['partner', 'By vendor-customer'], ['account', 'By payment account'], ['incoterm', 'By incoterm'], ['month', 'By month']] as const) {
    const g = (data.groups as any)[d] as ReturnType<typeof group>;
    sheet(wb, title, gcols(DIMENSIONS[d]), g.map((r) => clean(r)), { key: 'Total', amount: k.total, share: 1, import: k.import, free_issue: k.free_issue, export: k.export, lines: k.lines, posted: k.posted });
  }
  if (data.free_issue) {
    const fi = data.free_issue;
    sheet(wb, 'Free issue', [
      { header: 'FI no.', key: 'fi_number', width: 15 }, { header: 'Customer', key: 'customer', width: 26 }, { header: 'Project', key: 'project', width: 10 },
      { header: 'Agent', key: 'agent', width: 20 }, { header: 'Invoice ref', key: 'invoice_ref', width: 15 }, { header: 'Currency', key: 'currency', width: 8 },
      { header: 'Invoice amount', key: 'invoice_amount', width: 15, fmt: AED_FMT }, { header: 'Qty', key: 'qty', width: 10 }, { header: 'Consignments', key: 'consignments', width: 12 },
      { header: 'Clearances', key: 'refs', width: 26 }, { header: 'Shipment', key: 'ship_status', width: 11 }, { header: 'Clearance status', key: 'status', width: 16 },
      { header: 'Clearance cost (AED)', key: 'cost', width: 17, fmt: AED_FMT }, { header: 'Cost % of invoice', key: 'cost_pct', width: 14, fmt: PCT },
    ], fi.rows.map((x) => clean({ ...x, qty: `${x.quantity} ${x.uom}`, refs: x.refs.join(', ') })), { fi_number: 'Total', cost: fi.cost });
  }
  sheet(wb, 'Cost lines', [
    { header: 'Paid on', key: 'date', width: 11 }, { header: 'Function', key: 'trade', width: 10 }, { header: 'PO / SO / FI', key: 'order_number', width: 16 },
    { header: 'Vendor / customer', key: 'partner', width: 26 }, { header: 'Project', key: 'project', width: 10 }, { header: 'Incoterm', key: 'incoterm', width: 9 },
    { header: 'Consignment', key: 'consignment', width: 11 }, { header: 'Clearance / export ref', key: 'ref', width: 16 }, { header: 'Cost category', key: 'category', width: 15 },
    { header: 'Activity', key: 'activity', width: 26 }, { header: 'Payment account', key: 'account', width: 22 }, { header: 'Reference', key: 'reference', width: 16 },
    { header: 'Amount (AED)', key: 'amount', width: 14, fmt: AED_FMT }, { header: 'Posted', key: 'posted_s', width: 8 },
  ], data.lines.map((l) => clean({ ...l, trade: tradeOf(l), posted_s: l.posted ? 'Yes' : 'No' })), { date: 'Total', amount: k.total });
  return wb;
}
