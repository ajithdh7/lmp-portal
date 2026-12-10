import { useState } from 'react';
import { useNavigate } from 'react-router';
import { aed, Alert, Badge, fmtDate, Loading, Progress, StatusBadge, useApi, usePage, pct } from '../components/ui';
import type { Clearance } from '../types';

export function ClearanceList() {
  usePage('Import — Clearance');
  const nav = useNavigate();
  const [status, setStatus] = useState('');
  const { data, error } = useApi<Clearance[]>(`/clearances${status ? `?status=${encodeURIComponent(status)}` : ''}`);

  return (
    <>
      <div className="tabs">
        {[['', 'All'], ['In Progress', 'In progress'], ['Cleared', 'Cleared']].map(([k, l]) => (
          <button key={k} className={`tab ${status === k ? 'act' : ''}`} onClick={() => setStatus(k)}>{l}</button>
        ))}
      </div>
      {data?.length === 0 && !status && <Alert tone="a" icon="ti-info-circle">No clearance records yet. Open an arrived PO or free issue line and click "Convert to clearance" to create one.</Alert>}
      <div className="card flush">
        {!data ? <Loading error={error} /> : (
          <table>
            <thead><tr><th>Clearance ref</th><th>Source</th><th>Covers</th><th>Vendor / customer</th><th>Project</th><th>Officer</th><th>Opened</th><th>Activity progress</th><th className="num">Total cost</th><th>Status</th></tr></thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.id} className="cl" onClick={() => nav(`/clearances/${c.id}`)}>
                  <td className="link" style={{ whiteSpace: 'nowrap' }}>{c.ref}</td>
                  <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{c.po_number}</td>
                  <td>{c.source === 'FI' ? <Badge c="bp" icon="ti-gift">Free issue</Badge> : c.consignment_seq ? <Badge c="bp" icon="ti-git-branch">{c.consignment_seq} of {c.consignment_total}{c.bl_awb ? ` · ${c.bl_awb}` : ''}</Badge> : <Badge c="bn">Whole PO</Badge>}</td>
                  <td>{c.vendor}</td><td>{c.project_code}</td><td>{c.assigned_to_name ?? '—'}</td><td>{fmtDate(c.created_at)}</td>
                  <td><div className="row"><Progress value={pct(c.closed_steps, c.total_steps)} width={90} /><span className="small muted" style={{ fontWeight: 600 }}>{c.closed_steps}/{c.total_steps}</span></div></td>
                  <td className="num" style={{ fontWeight: 600 }}>{aed(c.total_cost)}</td>
                  <td><StatusBadge s={c.status} /></td>
                </tr>
              ))}
              {data.length === 0 && status && <tr><td colSpan={10} className="empty">No clearances with this status.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
