import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../db.js';
import { followupsFor } from '../followup.js';
import { exportFollowupsFor } from '../exportFollowup.js';

/** Dashboard v2: one filtered snapshot for the function bands, the pending work queue and notifications. */
export const overviewRouter = Router();

const PERIODS = { month: 'This month', '30d': 'Last 30 days', quarter: 'This quarter', ytd: 'Year to date', '12m': 'Last 12 months', all: 'All time' } as const;
const Q = z.object({
  project: z.string().trim().max(40).optional().default(''),
  officer: z.coerce.number().int().optional(),
  period: z.enum(Object.keys(PERIODS) as [keyof typeof PERIODS]).optional().default('month'),
  trade: z.enum(['all', 'import', 'export']).optional().default('all'),
});

// Start and the equal-length previous window, so each figure can show its change.
function windowFor(p: keyof typeof PERIODS): { from: string; prev: string } {
  const now = new Date();
  const d = (x: Date) => x.toISOString().slice(0, 10);
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  switch (p) {
    case 'month': return { from: d(new Date(Date.UTC(y, m, 1))), prev: d(new Date(Date.UTC(y, m - 1, 1))) };
    case '30d': return { from: d(new Date(Date.now() - 30 * 864e5)), prev: d(new Date(Date.now() - 60 * 864e5)) };
    case 'quarter': { const q = Math.floor(m / 3) * 3; return { from: d(new Date(Date.UTC(y, q, 1))), prev: d(new Date(Date.UTC(y, q - 3, 1))) }; }
    case 'ytd': return { from: d(new Date(Date.UTC(y, 0, 1))), prev: d(new Date(Date.UTC(y - 1, 0, 1))) };
    case '12m': return { from: d(new Date(Date.UTC(y - 1, m + 1, 1))), prev: d(new Date(Date.UTC(y - 2, m + 1, 1))) };
    default: return { from: '1900-01-01', prev: '1900-01-01' };
  }
}

const days = (a: string | Date | null) => (a ? Math.floor((Date.now() - new Date(a).getTime()) / 864e5) : null);

overviewRouter.get('/', async (req, res) => {
  const f = Q.parse(req.query);
  const { from, prev } = windowFor(f.period);
  const userId = req.user!.id;

  // Filter fragments. $1 = project ('' = all), $2 = officer (null = all).
  const P = [f.project, f.officer ?? null];
  const poWhere = `($1 = '' OR p.project_code = $1) AND ($2::int IS NULL OR p.logistics_officer_id = $2)`;
  const soWhere = `($1 = '' OR s.project_code = $1)`;
  // Clearances can come from a PO or a free issue line (no PO); the officer filter maps to whoever keyed the line in.
  const clrWhere = `($1 = '' OR COALESCE(p.project_code, fi.project_code) = $1) AND ($2::int IS NULL OR p.logistics_officer_id = $2 OR (p.id IS NULL AND fi.created_by = $2))`;
  const fiWhere = `($1 = '' OR fi.project_code = $1) AND ($2::int IS NULL OR fi.created_by = $2)`;
  const costWhere = `($1 = '' OR c.project_code = $1)`;
  const showImport = f.trade !== 'export', showExport = f.trade !== 'import';

  const [projects, officers] = await Promise.all([
    query(`SELECT DISTINCT project_code AS code FROM (SELECT project_code FROM purchase_orders UNION SELECT project_code FROM sales_orders UNION SELECT project_code FROM free_issues) x
           WHERE project_code IS NOT NULL AND project_code <> '' ORDER BY 1`),
    query(`SELECT id, name FROM users WHERE role IN ('logistics','admin') AND active ORDER BY name`),
  ]);

  // ---------- Import ----------
  const pos = showImport ? await query(`SELECT p.* FROM po_overview p WHERE ${poWhere} ORDER BY p.po_number`, P) : [];
  const stageOf = (p: any) => p.clearance_status === 'Cleared' ? 'Cleared'
    : p.clearance_count > 0 ? 'In clearance'
    : p.ship_status === 'Arrived' || p.arrived_count > 0 ? 'Arrived'
    : p.ship_status === 'In Transit' || p.ship_status === 'Partial' ? 'In transit' : 'Awaiting dispatch';
  const STAGES = ['Awaiting dispatch', 'In transit', 'Arrived', 'In clearance', 'Cleared'];
  const pipeline = STAGES.map((s) => ({ stage: s, count: pos.filter((p) => stageOf(p) === s).length }));
  const open = pos.filter((p) => p.clearance_status !== 'Cleared');
  const incoterms: Record<string, number> = {};
  for (const p of open) { const k = (p.incoterms || 'Not set').toUpperCase(); incoterms[k] = (incoterms[k] ?? 0) + 1; }

  const arrivals = showImport ? await query(`
    SELECT p.id, p.po_number, p.vendor, p.project_code, NULL::int AS seq, p.eta, p.vessel, p.bl_awb FROM purchase_orders p
      WHERE ${poWhere} AND NOT p.is_partial AND p.ship_status <> 'Arrived' AND p.eta IS NOT NULL AND p.eta <= CURRENT_DATE + 14
    UNION ALL
    SELECT p.id, p.po_number, p.vendor, p.project_code, pc.seq, pc.eta, pc.vessel, pc.bl_awb FROM po_consignments pc JOIN purchase_orders p ON p.id = pc.po_id
      WHERE ${poWhere} AND NOT pc.arrived AND pc.eta IS NOT NULL AND pc.eta <= CURRENT_DATE + 14
    UNION ALL
    SELECT -fi.id, fi.fi_number, fi.customer, fi.project_code, NULL::int, fi.eta, '', fi.bl_awb FROM free_issues fi
      WHERE ${fiWhere} AND NOT fi.is_partial AND fi.ship_status <> 'Arrived' AND fi.eta IS NOT NULL AND fi.eta <= CURRENT_DATE + 14
    UNION ALL
    SELECT -fi.id, fi.fi_number, fi.customer, fi.project_code, fc.seq, fc.eta, fc.vessel, fc.bl_awb FROM fi_consignments fc JOIN free_issues fi ON fi.id = fc.fi_id
      WHERE ${fiWhere} AND NOT fc.arrived AND fc.eta IS NOT NULL AND fc.eta <= CURRENT_DATE + 14
    ORDER BY eta LIMIT 8`, P) : [];

  const fu = await followupsFor(open.filter((p) => p.ship_status !== 'Arrived'));
  const fuCounts = { freight_to_arrange: 0, quotes_out: 0, quotes_in: 0, awaiting_forwarder: 0, supplier_link: 0, awaiting_supplier: 0, supplier_review: 0, prefiling: 0 };
  const pending: any[] = [];
  const push = (r: any) => pending.push({ owner: 'Logistics', ...r });
  for (const p of open) {
    for (const t of fu.get(p.id)?.targets ?? []) {
      const base = { ref: p.po_number + (t.seq ? ` · C${t.seq}` : ''), link: `/pos/${p.id}`, party: p.vendor, project: p.project_code, officer: p.logistics_officer_name, eta: t.eta };
      const age = days(p.created_at);
      switch (t.state) {
        case 'freight_to_arrange': case 'unknown_incoterm':
          fuCounts.freight_to_arrange++; push({ ...base, type: 'Freight', stage: t.state === 'unknown_incoterm' ? 'Set Incoterm' : 'Arrange freight', detail: `${p.incoterms || 'No Incoterm'} · buyer arranges freight`, age, priority: t.days_to_eta !== null && t.days_to_eta <= 14 ? 'High' : 'Medium' }); break;
        case 'quotes_requested': fuCounts.quotes_out++; break;
        case 'quotes_in': fuCounts.quotes_in++; push({ ...base, type: 'Freight', stage: 'Award quote', detail: t.label, age, priority: 'High' }); break;
        case 'booking_requested': fuCounts.awaiting_forwarder++; break;
        case 'awaiting_supplier_link': fuCounts.supplier_link++; push({ ...base, type: 'Supplier', stage: 'Send supplier link', detail: `${p.incoterms} · supplier arranges freight`, age, priority: 'Medium' }); break;
        case 'awaiting_supplier': case 'correction_requested': fuCounts.awaiting_supplier++; break;
        case 'supplier_submitted': fuCounts.supplier_review++; push({ ...base, type: 'Supplier', stage: 'Review shipment notice', detail: 'Supplier submitted BL/AWB, ETD, ETA', age, priority: 'High' }); break;
      }
      if (t.prefiling) { fuCounts.prefiling++; push({ ...base, type: 'Customs', owner: 'Customs', stage: 'Pre-file BOE', detail: `Arrives in ${t.days_to_eta} day${t.days_to_eta === 1 ? '' : 's'}`, age, due: t.days_to_eta, priority: 'High' }); }
    }
  }

  // ---------- Clearance ----------
  const clr = showImport ? await query(`
    SELECT c.id, c.ref, c.status, c.created_at, c.cleared_at, COALESCE(p.po_number, fi.fi_number) AS po_number,
      COALESCE(p.vendor, fi.customer) AS vendor, COALESCE(p.project_code, fi.project_code) AS project_code, COALESCE(pc.seq, fc.seq) AS seq,
      count(a.*)::int AS total, count(a.*) FILTER (WHERE a.status <> 'pending')::int AS done,
      COALESCE(sum(a.amount) FILTER (WHERE a.status = 'done'), 0)::float AS cost,
      (array_agg(a.name ORDER BY a.seq) FILTER (WHERE a.status = 'pending'))[1] AS next_activity
    FROM clearances c LEFT JOIN purchase_orders p ON p.id = c.po_id LEFT JOIN free_issues fi ON fi.id = c.fi_id
    LEFT JOIN po_consignments pc ON pc.id = c.consignment_id LEFT JOIN fi_consignments fc ON fc.id = c.fi_consignment_id LEFT JOIN activities a ON a.clearance_id = c.id
    WHERE ${clrWhere} GROUP BY c.id, p.id, fi.id, pc.seq, fc.seq ORDER BY c.created_at`, P) : [];
  const inProg = clr.filter((c) => c.status !== 'Cleared');
  const clearedIn = clr.filter((c) => c.cleared_at && c.cleared_at >= new Date(from));
  const clearedPrev = clr.filter((c) => c.cleared_at && c.cleared_at >= new Date(prev) && c.cleared_at < new Date(from));
  const avg = (xs: any[]) => xs.length ? Math.round(xs.reduce((s, c) => s + (c.cleared_at - c.created_at) / 864e5, 0) / xs.length * 10) / 10 : null;
  const activityMix = showImport ? await query(`
    SELECT a.name, a.seq, count(*) FILTER (WHERE a.status = 'done')::int AS done, count(*) FILTER (WHERE a.status = 'na')::int AS na,
      count(*) FILTER (WHERE a.status = 'pending')::int AS pending
    FROM activities a JOIN clearances c ON c.id = a.clearance_id LEFT JOIN purchase_orders p ON p.id = c.po_id LEFT JOIN free_issues fi ON fi.id = c.fi_id
    WHERE ${clrWhere} AND c.status <> 'Cleared' GROUP BY a.name, a.seq ORDER BY a.seq`, P) : [];
  for (const c of inProg) {
    pending.push({ type: 'Clearance', owner: 'Customs', ref: c.ref, link: `/clearances/${c.id}`, party: c.vendor, project: c.project_code,
      stage: c.next_activity ? `Next: ${c.next_activity}` : 'Mark cleared', detail: `${c.po_number}${c.seq ? ` · C${c.seq}` : ''} · ${c.done}/${c.total} activities`,
      age: days(c.created_at), priority: (days(c.created_at) ?? 0) > 7 ? 'High' : 'Medium' });
  }
  const readyToClear = showImport ? await query(`
    SELECT p.id, p.po_number, p.vendor, p.project_code, NULL::int AS seq, p.updated_at AS since FROM purchase_orders p
      WHERE ${poWhere} AND NOT p.is_partial AND p.ship_status = 'Arrived' AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.po_id = p.id)
    UNION ALL
    SELECT p.id, p.po_number, p.vendor, p.project_code, pc.seq, pc.arrived_at FROM po_consignments pc JOIN purchase_orders p ON p.id = pc.po_id
      WHERE ${poWhere} AND p.is_partial AND pc.arrived AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.consignment_id = pc.id)
    UNION ALL
    SELECT -fi.id, fi.fi_number, fi.customer, fi.project_code, NULL::int, COALESCE(fi.arrived_at, fi.updated_at) FROM free_issues fi
      WHERE ${fiWhere} AND NOT fi.is_partial AND fi.ship_status = 'Arrived' AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.fi_id = fi.id)
    UNION ALL
    SELECT -fi.id, fi.fi_number, fi.customer, fi.project_code, fc.seq, fc.arrived_at FROM fi_consignments fc JOIN free_issues fi ON fi.id = fc.fi_id
      WHERE ${fiWhere} AND fc.arrived AND NOT EXISTS (SELECT 1 FROM clearances c WHERE c.fi_consignment_id = fc.id)`, P) : [];
  for (const r of readyToClear) pending.push({ type: 'Clearance', owner: 'Customs', ref: r.po_number + (r.seq ? ` · C${r.seq}` : ''), link: r.id < 0 ? `/free-issues/${-r.id}` : `/pos/${r.id}`, party: r.vendor,
    project: r.project_code, stage: 'Convert to clearance', detail: 'Arrived, no clearance yet', age: days(r.since), priority: 'High' });

  // ---------- Export ----------
  const sos = showExport ? await query(`
    SELECT s.*, (s.ship_date - CURRENT_DATE) AS days_left,
      (SELECT count(*) FROM activities a WHERE a.so_id = s.id)::int AS total,
      (SELECT count(*) FROM activities a WHERE a.so_id = s.id AND a.status <> 'pending')::int AS done,
      (SELECT a.name FROM activities a WHERE a.so_id = s.id AND a.status = 'pending' ORDER BY a.seq LIMIT 1) AS next_activity
    FROM sales_orders s WHERE ${soWhere} ORDER BY s.ship_date NULLS LAST`, [f.project]) : [];
  const soStatus = ['Not Started', 'In Progress', 'Completed'].map((s) => ({ status: s, count: sos.filter((x) => (x.doc_status === 'Partially Completed' ? 'In Progress' : x.doc_status) === s).length }));
  const soOpen = sos.filter((s) => s.doc_status !== 'Completed');
  // One pending row per export unit (whole SO, or each consignment of a partial SO) that has not completed its export steps.
  const units = soOpen.length ? await query(`
    SELECT a.so_id, a.so_consignment_id, sc.seq, count(*)::int AS total, count(*) FILTER (WHERE a.status <> 'pending')::int AS done,
      (array_agg(a.name ORDER BY a.seq) FILTER (WHERE a.status = 'pending'))[1] AS next_activity
    FROM activities a LEFT JOIN so_consignments sc ON sc.id = a.so_consignment_id
    WHERE a.so_id = ANY($1) AND COALESCE(sc.doc_status, '') <> 'Completed' GROUP BY 1, 2, 3`, [soOpen.map((s) => s.id)]) : [];
  const soCons = soOpen.length ? await query(`SELECT id, so_id, seq FROM so_consignments WHERE so_id = ANY($1) AND doc_status <> 'Completed' ORDER BY seq`, [soOpen.map((s) => s.id)]) : [];
  for (const s of soOpen) {
    const none = { total: 0, done: 0, next_activity: null };
    const cons = s.is_partial ? soCons.filter((c) => c.so_id === s.id) : [];
    const rows = cons.length
      ? cons.map((c) => ({ ...none, seq: c.seq, ...(units.find((u) => u.so_consignment_id === c.id) ?? {}) }))
      : [{ ...none, seq: null, ...(units.find((u) => u.so_id === s.id && !u.so_consignment_id) ?? {}) }];
    for (const u of rows) pending.push({ type: 'Export', owner: 'Logistics', ref: s.so_number + (u.seq ? ` · C${u.seq}` : ''), link: `/sos/${s.id}`, party: s.customer, project: s.project_code,
      stage: !u.total ? 'Start export activities' : u.next_activity ? `Next: ${u.next_activity}` : 'Complete export', detail: `${s.destination || '—'} · ${u.done}/${u.total} activities`,
      due: s.days_left, age: days(s.created_at), priority: s.days_left !== null && s.days_left <= 5 ? 'High' : s.days_left !== null && s.days_left <= 14 ? 'Medium' : 'Low' });
  }
  const efu = await exportFollowupsFor(soOpen);
  const exFu = { freight_to_book: 0, quotes_out: 0, quotes_in: 0, awaiting_forwarder: 0, insurance: 0, customer_link: 0, awaiting_customer: 0, customer_review: 0, booked: 0, preship: 0 };
  for (const s of soOpen) {
    for (const t of efu.get(s.id)?.targets ?? []) {
      const base = { ref: s.so_number + (t.seq ? ` · C${t.seq}` : ''), link: `/sos/${s.id}`, party: s.customer, project: s.project_code, owner: 'Logistics', due: t.days_to_due, age: days(s.created_at) };
      const soon = t.days_to_due !== null && t.days_to_due <= 10 ? 'High' : 'Medium';
      switch (t.state) {
        case 'freight_to_arrange': case 'unknown_incoterm':
          exFu.freight_to_book++; pending.push({ ...base, type: 'Export', stage: t.state === 'unknown_incoterm' ? 'Set Incoterm' : 'Book freight', detail: `${s.incoterms || 'No Incoterm'} · Fabtech books main freight`, priority: soon }); break;
        case 'quotes_requested': exFu.quotes_out++; break;
        case 'quotes_in': exFu.quotes_in++; pending.push({ ...base, type: 'Export', stage: 'Award quote', detail: t.label, priority: 'High' }); break;
        case 'booking_requested': exFu.awaiting_forwarder++; break;
        case 'insurance_needed': exFu.insurance++; pending.push({ ...base, type: 'Export', stage: 'Cargo insurance', detail: `${s.incoterms} · Fabtech insures the cargo`, priority: 'High' }); break;
        case 'awaiting_customer_link': exFu.customer_link++; pending.push({ ...base, type: 'Customer', stage: 'Send customer link', detail: `${s.incoterms} · buyer arranges freight`, priority: soon }); break;
        case 'awaiting_customer': case 'correction_requested': exFu.awaiting_customer++; break;
        case 'customer_submitted': exFu.customer_review++; pending.push({ ...base, type: 'Customer', stage: "Review buyer's booking", detail: 'Customer submitted forwarder, booking and cut-off', priority: 'High' }); break;
        case 'booked': case 'customer_confirmed': exFu.booked++; break;
      }
      if (t.preship) { exFu.preship++; pending.push({ ...base, type: 'Export', stage: 'Export declaration & docs', detail: `Cut-off / ETD in ${t.days_to_due} day${t.days_to_due === 1 ? '' : 's'}`, priority: 'High' }); }
    }
  }
  const exportMix = showExport ? await query(`
    SELECT a.name, a.seq, count(*) FILTER (WHERE a.status = 'done')::int AS done, count(*) FILTER (WHERE a.status = 'na')::int AS na,
      count(*) FILTER (WHERE a.status = 'pending')::int AS pending
    FROM activities a JOIN sales_orders s ON s.id = a.so_id WHERE ${soWhere} AND s.doc_status <> 'Completed' GROUP BY a.name, a.seq ORDER BY a.seq`, [f.project]) : [];

  // ---------- Costs ----------
  const dir = f.trade === 'import' ? `AND c.direction = 'IMPORT'` : f.trade === 'export' ? `AND c.direction = 'EXPORT'` : '';
  const cost = await one(`SELECT
      COALESCE(sum(amount) FILTER (WHERE posted_at >= $2), 0)::float AS period,
      COALESCE(sum(amount) FILTER (WHERE posted_at >= $3 AND posted_at < $2), 0)::float AS prev,
      COALESCE(sum(amount) FILTER (WHERE posted_at >= $2 AND direction = 'IMPORT'), 0)::float AS import,
      COALESCE(sum(amount) FILTER (WHERE posted_at >= $2 AND direction = 'EXPORT'), 0)::float AS export,
      count(*) FILTER (WHERE posted_at >= $2)::int AS lines
    FROM cost_postings c WHERE ${costWhere} ${dir}`, [f.project, from, prev]);
  const byProject = await query(`SELECT project_code AS label, sum(amount)::float AS value FROM cost_postings c
    WHERE ${costWhere} ${dir} AND posted_at >= $2 GROUP BY 1 ORDER BY 2 DESC LIMIT 6`, [f.project, from]);
  const byAccount = await query(`SELECT COALESCE(pa.name, 'Unassigned') AS label, sum(c.amount)::float AS value FROM cost_postings c
    LEFT JOIN payment_accounts pa ON pa.id = c.payment_account_id WHERE ${costWhere} ${dir} AND c.posted_at >= $2 GROUP BY 1 ORDER BY 2 DESC LIMIT 6`, [f.project, from]);
  const byActivity = await query(`SELECT activity_name AS label, sum(amount)::float AS value FROM cost_postings c
    WHERE ${costWhere} ${dir} AND posted_at >= $2 GROUP BY 1 ORDER BY 2 DESC LIMIT 6`, [f.project, from]);
  const trend = await query(`SELECT to_char(m, 'Mon') AS label, to_char(m, 'YYYY-MM') AS key,
      COALESCE((SELECT sum(amount) FROM cost_postings c WHERE ${costWhere} ${dir} AND direction = 'IMPORT' AND date_trunc('month', posted_at) = m), 0)::float AS import,
      COALESCE((SELECT sum(amount) FROM cost_postings c WHERE ${costWhere} ${dir} AND direction = 'EXPORT' AND date_trunc('month', posted_at) = m), 0)::float AS export
    FROM generate_series(date_trunc('month', now()) - interval '5 months', date_trunc('month', now()), interval '1 month') m ORDER BY m`, [f.project]);

  // ---------- Notifications ----------
  const notes = await query('SELECT id, title, body, link, created_at, read_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 8', [userId]);
  const { unread } = (await one('SELECT count(*)::int AS unread FROM notifications WHERE user_id = $1 AND read_at IS NULL', [userId]))!;

  const PR: Record<string, number> = { High: 0, Medium: 1, Low: 2 };
  pending.sort((a, b) => PR[a.priority] - PR[b.priority] || (a.due ?? 999) - (b.due ?? 999) || (b.age ?? 0) - (a.age ?? 0));

  res.json({
    filters: { ...f, from, periods: PERIODS, projects: projects.map((p) => p.code), officers },
    vitals: {
      open_pos: open.length, partial_pos: open.filter((p) => p.is_partial).length,
      in_transit: pipeline[1].count, arriving_14d: arrivals.length,
      clearances_in_progress: inProg.length, cleared_period: clearedIn.length, cleared_prev: clearedPrev.length,
      open_sos: soOpen.length, sos_due_7d: soOpen.filter((s) => s.days_left !== null && s.days_left <= 7).length,
      cost_period: cost!.period, cost_prev: cost!.prev,
      pending: pending.length, pending_high: pending.filter((p) => p.priority === 'High').length,
    },
    import: { pipeline, incoterms: Object.entries(incoterms).map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count), arrivals, followup: fuCounts, show: showImport },
    clearance: { in_progress: inProg.slice(0, 6), activity_mix: activityMix, avg_days: avg(clearedIn), avg_days_prev: avg(clearedPrev), cleared_period: clearedIn.length, ready: readyToClear.length, show: showImport },
    export: { status: soStatus, due: soOpen.filter((s) => s.ship_date).slice(0, 5), activity_mix: exportMix, value_open: soOpen.reduce((s, x) => s + Number(x.value || 0), 0), followup: exFu, show: showExport },
    costs: { ...cost, byProject, byAccount, byActivity, trend },
    pending,
    notifications: { unread, items: notes },
  });
});
