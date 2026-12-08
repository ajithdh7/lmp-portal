import { useState } from 'react';
import { useNavigate } from 'react-router';
import { aed, Alert, Badge, Kpi, Loading, StatusBadge, useApi, usePage } from '../components/ui';

interface Summary {
  totals: { import_total: number; export_total: number; clearances_posted: number; exports_posted: number; avg_days_to_clear: number | null };
  byProject: { project_code: string; import_total: number; export_total: number; total: number }[];
  byAccount: { account: string; total: number; payments: number }[];
  byActivity: { activity_name: string; direction: string; total: number; payments: number }[];
  records: { type: 'Import' | 'Export'; id: number; ref: string; source: string; partner: string; project_code: string; status: string; total_cost: number }[];
}

const monthStart = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10); };

export function Reports() {
  const nav = useNavigate();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [project, setProject] = useState('');
  const qs = new URLSearchParams(Object.entries({ from, to, project }).filter(([, v]) => v)).toString();
  usePage('Reports', <a className="btn btn-sm" href={`/api/reports/postings.csv${qs ? `?${qs}` : ''}`}><i className="ti ti-download" />Export CSV</a>, [qs]);
  const { data, error } = useApi<Summary>(`/reports/summary${qs ? `?${qs}` : ''}`);

  const max = Math.max(1, ...(data?.byProject.map((p) => p.total) ?? []));

  return (
    <>
      <div className="card">
        <div className="row">
          <div><label className="fl">From</label><input className="fi" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div><label className="fl">To</label><input className="fi" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <div><label className="fl">Project code</label><input className="fi" value={project} placeholder="All projects" onChange={(e) => setProject(e.target.value.toUpperCase())} /></div>
          <div style={{ alignSelf: 'flex-end' }} className="row">
            <button className="btn btn-sm" onClick={() => { setFrom(monthStart()); setTo(''); }}>This month</button>
            <button className="btn btn-sm" onClick={() => { setFrom(''); setTo(''); setProject(''); }}>Clear</button>
          </div>
        </div>
      </div>
      {!data ? <Loading error={error} /> : (
        <>
          <Alert tone="a" icon="ti-info-circle">Figures are posted costs: they are booked to the project code when a clearance is marked Cleared or an export is Completed.</Alert>
          <div className="kgrid">
            <Kpi label="Import costs" value={aed(data.totals.import_total)} sub={`${data.totals.clearances_posted} clearances`} />
            <Kpi label="Export costs" tone="warn" value={aed(data.totals.export_total)} sub={`${data.totals.exports_posted} exports`} />
            <Kpi label="Total logistics cost" tone="success" color="var(--success)" value={aed(data.totals.import_total + data.totals.export_total)} />
            <Kpi label="Average days to clear" tone="purple" value={data.totals.avg_days_to_clear ?? '—'} sub="From convert to Cleared" />
          </div>
          <div className="grid2">
            <div className="card">
              <div className="ct" style={{ marginBottom: 12 }}>Cost by project code</div>
              {data.byProject.map((p) => (
                <div key={p.project_code} style={{ marginBottom: 10 }}>
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                    <span style={{ fontWeight: 500, cursor: 'pointer' }} onClick={() => setProject(p.project_code)}>{p.project_code}</span>
                    <span><span className="muted small">imp {aed(p.import_total)} · exp {aed(p.export_total)}</span> <strong>{aed(p.total)}</strong></span>
                  </div>
                  <div className="pb"><div className="pf" style={{ width: `${(p.total / max) * 100}%` }} /></div>
                </div>
              ))}
              {data.byProject.length === 0 && <p className="muted">No posted costs in this period.</p>}
            </div>
            <div className="card">
              <div className="ct" style={{ marginBottom: 12 }}>Cost by payment account</div>
              {data.byAccount.map((a) => (
                <div className="doc-row" key={a.account} style={{ fontSize: 12 }}>
                  <span style={{ fontWeight: 500 }}>{a.account} <span className="muted small">({a.payments} payment{a.payments === 1 ? "" : "s"})</span></span>
                  <Badge c="bn">{aed(a.total)}</Badge>
                </div>
              ))}
              {data.byAccount.length === 0 && <p className="muted">No posted costs in this period.</p>}
            </div>
          </div>
          <div className="card">
            <div className="ct" style={{ marginBottom: 12 }}>Cost by activity</div>
            <table>
              <thead><tr><th>Activity</th><th>Direction</th><th className="num">Payments</th><th className="num">Total</th></tr></thead>
              <tbody>
                {data.byActivity.map((a) => <tr key={a.activity_name + a.direction}><td>{a.activity_name}</td><td><Badge c={a.direction === 'IMPORT' ? 'ba' : 'bs'}>{a.direction}</Badge></td><td className="num">{a.payments}</td><td className="num" style={{ fontWeight: 600 }}>{aed(a.total)}</td></tr>)}
              </tbody>
            </table>
          </div>
          <div className="card">
            <div className="ct" style={{ marginBottom: 12 }}>All clearance and export records</div>
            <table>
              <thead><tr><th>Reference</th><th>Source</th><th>Type</th><th>Vendor / customer</th><th>Project</th><th className="num">Total cost</th><th>Status</th></tr></thead>
              <tbody>
                {data.records.map((r) => (
                  <tr key={r.type + r.id} className="cl" onClick={() => nav(r.type === 'Import' ? `/clearances/${r.id}` : `/export-activities/${r.id}`)}>
                    <td className="link">{r.ref}</td><td>{r.source}</td><td><Badge c={r.type === 'Import' ? 'ba' : 'bs'}>{r.type}</Badge></td>
                    <td>{r.partner}</td><td>{r.project_code}</td><td className="num" style={{ fontWeight: 600 }}>{aed(r.total_cost)}</td><td><StatusBadge s={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
