import { Router } from 'express';
import { z } from 'zod';
import { query, one } from '../db.js';
import { CostFilters, report, tradeOf, workbook } from '../costReport.js';

export const reportsRouter = Router();

const range = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  project: z.string().trim().optional(),
});

function filters(q: unknown) {
  const r = range.parse(q);
  const where: string[] = [];
  const params: unknown[] = [];
  if (r.from) { params.push(r.from); where.push(`cp.posted_at >= $${params.length}::date`); }
  if (r.to) { params.push(r.to); where.push(`cp.posted_at < ($${params.length}::date + 1)`); }
  if (r.project) { params.push(r.project); where.push(`cp.project_code = $${params.length}`); }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

/** Posted costs (from Cleared clearances and Completed exports), grouped for the Reports page. */
reportsRouter.get('/summary', async (req, res) => {
  const { sql, params } = filters(req.query);
  const totals = await one(
    `SELECT COALESCE(sum(amount) FILTER (WHERE direction='IMPORT'),0) AS import_total,
            COALESCE(sum(amount) FILTER (WHERE direction='EXPORT'),0) AS export_total,
            count(DISTINCT source_ref) FILTER (WHERE direction='IMPORT') AS clearances_posted,
            count(DISTINCT source_ref) FILTER (WHERE direction='EXPORT') AS exports_posted
     FROM cost_postings cp ${sql}`,
    params,
  );
  const byProject = await query(
    `SELECT project_code,
            COALESCE(sum(amount) FILTER (WHERE direction='IMPORT'),0) AS import_total,
            COALESCE(sum(amount) FILTER (WHERE direction='EXPORT'),0) AS export_total,
            sum(amount) AS total
     FROM cost_postings cp ${sql} GROUP BY project_code ORDER BY total DESC`,
    params,
  );
  const byAccount = await query(
    `SELECT COALESCE(pa.name, 'Unassigned') AS account, sum(cp.amount) AS total, count(*) AS payments
     FROM cost_postings cp LEFT JOIN payment_accounts pa ON pa.id = cp.payment_account_id ${sql}
     GROUP BY pa.name ORDER BY total DESC`,
    params,
  );
  const byActivity = await query(
    `SELECT activity_name, direction, sum(amount) AS total, count(*) AS payments FROM cost_postings cp ${sql}
     GROUP BY activity_name, direction ORDER BY total DESC`,
    params,
  );
  const avg = await one(
    `SELECT round(avg(EXTRACT(EPOCH FROM (cleared_at - created_at)) / 86400)::numeric, 1) AS avg_days_to_clear
     FROM clearances WHERE status = 'Cleared'`,
  );
  const records = await query(
    `SELECT 'Import' AS type, c.id, c.ref,
            p.po_number || CASE WHEN pc.seq IS NULL THEN '' ELSE ' · consignment ' || pc.seq END AS source,
            p.vendor AS partner, p.project_code, c.status,
            (SELECT COALESCE(sum(amount),0) FROM activities a WHERE a.clearance_id = c.id AND a.status='done') AS total_cost
       FROM clearances c JOIN purchase_orders p ON p.id = c.po_id LEFT JOIN po_consignments pc ON pc.id = c.consignment_id
     UNION ALL
     SELECT 'Export', s.id, s.so_number, s.so_number, s.customer, s.project_code, s.doc_status,
            (SELECT COALESCE(sum(amount),0) FROM activities a WHERE a.so_id = s.id AND a.status='done')
       FROM sales_orders s WHERE EXISTS (SELECT 1 FROM activities a WHERE a.so_id = s.id)
     UNION ALL
     SELECT 'Import', c.id, c.ref, fi.fi_number || CASE WHEN fc.seq IS NULL THEN '' ELSE ' · consignment ' || fc.seq END || ' · free issue', fi.customer, fi.project_code, c.status,
            (SELECT COALESCE(sum(amount),0) FROM activities a WHERE a.clearance_id = c.id AND a.status='done')
       FROM clearances c JOIN free_issues fi ON fi.id = c.fi_id LEFT JOIN fi_consignments fc ON fc.id = c.fi_consignment_id
     ORDER BY 1, 3`,
  );
  res.json({ totals: { ...totals, avg_days_to_clear: avg?.avg_days_to_clear ?? null }, byProject, byAccount, byActivity, records });
});

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

reportsRouter.get('/postings.csv', async (req, res) => {
  const { sql, params } = filters(req.query);
  const rows = await query(
    `SELECT cp.posted_at::date AS posted_on, cp.project_code, cp.direction, cp.order_number,
            COALESCE((SELECT 'Consignment ' || COALESCE(pc.seq, fc.seq) FROM clearances c LEFT JOIN po_consignments pc ON pc.id = c.consignment_id
              LEFT JOIN fi_consignments fc ON fc.id = c.fi_consignment_id WHERE c.ref = cp.source_ref AND COALESCE(pc.seq, fc.seq) IS NOT NULL), '') AS consignment,
            cp.source_ref, cp.activity_name,
            COALESCE(pa.name,'') AS payment_account, a.reference, a.paid_on, cp.amount, u.name AS posted_by
     FROM cost_postings cp
     LEFT JOIN payment_accounts pa ON pa.id = cp.payment_account_id
     LEFT JOIN activities a ON a.id = cp.activity_id
     LEFT JOIN users u ON u.id = cp.posted_by
     ${sql} ORDER BY cp.posted_at, cp.id`,
    params,
  );
  const header = ['Posted on', 'Project code', 'Direction', 'PO / SO', 'Consignment', 'Clearance / export ref', 'Activity', 'Payment account', 'Reference', 'Paid on', 'Amount (AED)', 'Posted by'];
  const lines = [header.join(','), ...rows.map((r) => Object.values(r).map(csvCell).join(','))];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="LMP_cost_postings_${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('﻿' + lines.join('\n') + '\n');
});

/** Cost report v2: filters, KPIs, insights, groupings, PO/SO roll-up and cost lines. */
reportsRouter.get('/cost', async (req, res) => {
  res.json(await report(CostFilters.parse(req.query)));
});

const stamp = () => new Date().toISOString().slice(0, 10);

reportsRouter.get('/cost.xlsx', async (req, res) => {
  const f = CostFilters.parse(req.query);
  const wb = await workbook(f, await report(f), req.user!.name);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="LMP_cost_report_${stamp()}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

reportsRouter.get('/rollup.csv', async (req, res) => {
  const data = await report(CostFilters.parse(req.query));
  const cats = ['Freight', 'Port & DO', 'Customs & duty', 'Certificates', 'Other'];
  const header = ['Type', 'PO / SO', 'Vendor / customer', 'Project', 'Incoterm', 'Logistics Officer', 'Clearances / refs', 'Status', 'Order value (AED)', ...cats.map((c) => `${c} (AED)`), 'Total cost (AED)', 'Cost % of value', 'Posted (AED)', 'Not posted (AED)', 'First payment', 'Last payment'];
  const rows = data.rollup.map((r: any) => [r.type, r.order_number, r.partner, r.project, r.incoterm, r.officer ?? '', r.refs.join(' / '), r.status, r.order_value ?? '',
    ...cats.map((c) => r.cats[c].toFixed(2)), r.total.toFixed(2), r.cost_pct === null ? '' : (r.cost_pct * 100).toFixed(2) + '%', r.posted.toFixed(2), r.unposted.toFixed(2), r.first, r.last]);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="LMP_PO_SO_cost_rollup_${stamp()}.csv"`);
  res.send('\ufeff' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n');
});

reportsRouter.get('/lines.csv', async (req, res) => {
  const data = await report(CostFilters.parse(req.query));
  const header = ['Paid on', 'Function', 'PO / SO / FI', 'Vendor / customer', 'Project', 'Incoterm', 'Consignment', 'Clearance / export ref', 'Cost category', 'Activity', 'Payment account', 'Reference', 'Amount (AED)', 'Posted'];
  const rows = data.lines.map((l) => [l.date, tradeOf(l), l.order_number, l.partner, l.project, l.incoterm, l.consignment ?? '', l.ref, l.category, l.activity, l.account, l.reference, l.amount.toFixed(2), l.posted ? 'Yes' : 'No']);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="LMP_cost_lines_${stamp()}.csv"`);
  res.send('\ufeff' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n');
});
