import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth';
import { aed, Badge, fmtDate, Loading, ShipBadge, StatusBadge, useApi, usePage } from '../components/ui';
import type { PO } from '../types';

const FILTERS = [
  ['all', 'All'], ['action', 'Follow-up needed'], ['partial', 'Partial shipments'], ['arrived', 'Arrived'], ['not-started', 'Clearance not started'], ['open', 'Open (not cleared)'],
] as const;

export function POList() {
  const nav = useNavigate();
  const { can } = useAuth();
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  usePage('Import — PO queue', can('upload:create') ? <button className="btn btn-p btn-sm" onClick={() => nav('/upload')}><i className="ti ti-upload" />Upload file</button> : null);
  const all = useApi<PO[]>('/pos');
  const { data, error } = useApi<PO[]>(`/pos?filter=${filter}&q=${encodeURIComponent(q)}`);
  const count = (f: string) => all.data?.filter((p) =>
    f === 'all' ? true : f === 'action' ? p.clearance_status === 'Not Started' && !!(p.followup?.needs_action || p.followup?.prefiling) : f === 'partial' ? p.is_partial : f === 'arrived' ? p.ship_status === 'Arrived' : f === 'not-started' ? p.clearance_count === 0 : p.clearance_status !== 'Cleared').length ?? '…';

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="tabs" style={{ flex: 1 }}>
          {FILTERS.map(([k, l]) => <button key={k} className={`tab ${filter === k ? 'act' : ''}`} onClick={() => setFilter(k)}>{l} ({count(k)})</button>)}
        </div>
        <input className="fi search" placeholder="Search PO, vendor, project" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 14 }} />
      </div>
      <div className="card flush">
        {!data ? <Loading error={error} /> : (
          <table>
            <thead><tr><th>PO number</th><th>Vendor</th><th>Incoterms</th><th className="num">Value</th><th>ETA</th><th>Project</th><th>Shipment</th><th>Follow-up</th><th>Consignments</th><th>Clearance</th><th>Days outstanding</th></tr></thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.id} className="cl" onClick={() => nav(`/pos/${p.id}`)}>
                  <td className="link" style={{ whiteSpace: 'nowrap' }}>{p.po_number}</td>
                  <td style={{ fontWeight: 500 }}>{p.vendor}</td>
                  <td>{p.incoterms && <Badge c="bn">{p.incoterms}</Badge>}</td>
                  <td className="num" style={{ fontWeight: 600 }}>{aed(p.value)}</td>
                  <td>{fmtDate(p.eta)}</td>
                  <td>{p.project_code}</td>
                  <td><ShipBadge s={p.ship_status} /></td>
                  <td className="fu-cell">{p.followup && (p.followup.state === 'arrived' ? <span className="muted small">—</span> : <><Badge c={p.followup.tone}>{p.followup.label}</Badge>{p.followup.prefiling && <> <Badge c="bw" icon="ti-alarm">Pre-file</Badge></>}</>)}</td>
                  <td>{p.is_partial ? <Badge c="bp" icon="ti-git-branch">{p.arrived_count}/{p.consignment_count} arrived · {p.cleared_count} cleared</Badge> : <Badge c="bn">Full shipment</Badge>}</td>
                  <td><StatusBadge s={p.clearance_status} /></td>
                  <td><span style={{ fontWeight: 700, color: p.clearance_status === 'Cleared' ? 'var(--text3)' : p.days_outstanding > 30 ? 'var(--danger)' : p.days_outstanding > 14 ? 'var(--warning)' : 'var(--success)' }}>{p.days_outstanding} days</span></td>
                </tr>
              ))}
              {data.length === 0 && <tr><td colSpan={11} className="empty">No purchase orders match.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
