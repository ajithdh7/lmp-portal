import { useNavigate } from 'react-router';
import { aedShort, Alert, DaysLeft, Kpi, Loading, ShipBadge, StatusBadge, useApi, usePage } from '../components/ui';

interface Dash {
  kpis: { active_pos: number; partial_pos: number; clearances_in_progress: number; clearances_cleared: number; active_sos: number; month_costs: number; month_projects: number };
  alerts: {
    readyToClear: { id: number; po_number: string; vendor: string; consignment_seq: number | null }[];
    partialInProgress: { id: number; po_number: string; vendor: string; arrived: number; total: number; clearance_count: number; cleared_count: number }[];
    overdue: { id: number; po_number: string; vendor: string; days: number; pending_consignments: number }[];
    soDueSoon: { id: number; so_number: string; customer: string; days_left: number }[];
  };
  pos: { id: number; po_number: string; vendor: string; ship_status: string; clearance_status: string }[];
  sos: { id: number; so_number: string; customer: string; doc_status: string; days_left: number | null }[];
}

export function Dashboard() {
  usePage('Dashboard');
  const nav = useNavigate();
  const { data, error } = useApi<Dash>('/dashboard');
  if (!data) return <Loading error={error} />;
  const { kpis, alerts } = data;
  const month = new Date().toLocaleString('en-GB', { month: 'short' });

  return (
    <>
      <div className="kgrid">
        <Kpi label="Active import POs" value={kpis.active_pos} sub={`${kpis.partial_pos} with partial shipments`} />
        <Kpi label="Clearances in progress" value={kpis.clearances_in_progress} tone="warn" color="var(--warning)" sub="Activities pending" />
        <Kpi label="Clearances completed" value={kpis.clearances_cleared} tone="success" color="var(--success)" sub={`${kpis.active_sos} export SOs open`} />
        <Kpi label={`Posted costs (${month})`} value={aedShort(kpis.month_costs)} tone="purple" sub={`Across ${kpis.month_projects} project${kpis.month_projects === 1 ? '' : 's'}`} />
      </div>

      {alerts.readyToClear.map((p) => (
        <Alert key={`${p.id}-${p.consignment_seq}`} tone="a" icon="ti-info-circle">
          <strong>Convert to clearance ready:</strong> {p.po_number} ({p.vendor}){' '}
          {p.consignment_seq ? `consignment ${p.consignment_seq} has arrived and needs its own clearance.` : 'has arrived and is awaiting clearance.'}{' '}
          <span className="lnk" onClick={() => nav(`/pos/${p.id}`)}>Open PO and convert →</span>
        </Alert>
      ))}
      {alerts.partialInProgress.map((c) => (
        <Alert key={c.id} tone="p" icon="ti-git-branch">
          <strong>Partial shipment:</strong> {c.po_number} ({c.vendor}) — {c.arrived} of {c.total} consignments arrived,{' '}
          {c.clearance_count} in clearance, {c.cleared_count} cleared.{' '}
          <span className="lnk" onClick={() => nav(`/pos/${c.id}`)}>View consignments →</span>
        </Alert>
      ))}
      {alerts.overdue.map((p) => (
        <Alert key={p.id} tone="w" icon="ti-alert-triangle">
          <strong>Outstanding PO:</strong> {p.po_number} ({p.vendor}) — {p.days} days outstanding
          {p.pending_consignments > 0 && `, ${p.pending_consignments} consignment${p.pending_consignments > 1 ? 's' : ''} pending arrival`}.{' '}
          <span className="lnk" onClick={() => nav(`/pos/${p.id}`)}>View PO →</span>
        </Alert>
      ))}
      {alerts.soDueSoon.map((s) => (
        <Alert key={s.id} tone="d" icon="ti-calendar-exclamation">
          <strong>Export due:</strong> {s.so_number} ({s.customer}) ships in {s.days_left} day{s.days_left === 1 ? '' : 's'} and documents are not complete.{' '}
          <span className="lnk" onClick={() => nav(`/sos/${s.id}`)}>Open SO →</span>
        </Alert>
      ))}

      <div className="grid2">
        <div className="card">
          <div className="ch"><div className="ct">Import POs</div><button className="btn btn-sm" onClick={() => nav('/pos')}>View all</button></div>
          <table>
            <thead><tr><th>PO number</th><th>Vendor</th><th>Shipment</th><th>Clearance</th></tr></thead>
            <tbody>
              {data.pos.map((p) => (
                <tr key={p.id} className="cl" onClick={() => nav(`/pos/${p.id}`)}>
                  <td className="link">{p.po_number}</td><td>{p.vendor}</td><td><ShipBadge s={p.ship_status} /></td><td><StatusBadge s={p.clearance_status} /></td>
                </tr>
              ))}
              {data.pos.length === 0 && <tr><td colSpan={4} className="empty">No POs yet. Upload a SAP export to begin.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="card">
          <div className="ch"><div className="ct">Export SOs</div><button className="btn btn-sm" onClick={() => nav('/sos')}>View all</button></div>
          <table>
            <thead><tr><th>SO number</th><th>Customer</th><th>Days left</th><th>Doc status</th></tr></thead>
            <tbody>
              {data.sos.map((s) => (
                <tr key={s.id} className="cl" onClick={() => nav(`/sos/${s.id}`)}>
                  <td className="link">{s.so_number}</td><td>{s.customer}</td>
                  <td>{s.doc_status === 'Completed' ? '—' : <DaysLeft d={s.days_left} />}</td><td><StatusBadge s={s.doc_status} /></td>
                </tr>
              ))}
              {data.sos.length === 0 && <tr><td colSpan={4} className="empty">No SOs yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
