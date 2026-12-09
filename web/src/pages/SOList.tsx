import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth';
import { aed, Badge, DaysLeft, fmtDate, Loading, StatusBadge, useApi, usePage } from '../components/ui';
import type { SO } from '../types';

export function SOList() {
  const nav = useNavigate();
  const { can } = useAuth();
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  usePage('Export — SO queue', can('upload:create') ? <button className="btn btn-p btn-sm" onClick={() => nav('/upload')}><i className="ti ti-upload" />Upload file</button> : null);
  const { data, error } = useApi<SO[]>(`/sos?filter=${filter}&q=${encodeURIComponent(q)}`);

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="tabs" style={{ flex: 1 }}>
          {[['all', 'All'], ['active', 'Open'], ['partial', 'Partial dispatch']].map(([k, l]) => (
            <button key={k} className={`tab ${filter === k ? 'act' : ''}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
        <input className="fi search" placeholder="Search SO, customer, destination" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 14 }} />
      </div>
      <div className="card flush">
        {!data ? <Loading error={error} /> : (
          <table>
            <thead><tr><th>SO number</th><th>Customer</th><th>Destination</th><th>Incoterms</th><th className="num">Value</th><th>Ship date</th><th>Project</th><th>Export follow-up</th><th>Dispatch</th><th>Days left</th><th>Doc status</th></tr></thead>
            <tbody>
              {data.map((s) => (
                <tr key={s.id} className="cl" onClick={() => nav(`/sos/${s.id}`)}>
                  <td className="link" style={{ whiteSpace: 'nowrap' }}>{s.so_number}</td>
                  <td style={{ fontWeight: 500 }}>{s.customer}</td><td>{s.destination || '—'}</td>
                  <td>{s.incoterms && <Badge c="bn">{s.incoterms}</Badge>}</td>
                  <td className="num" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{aed(s.value)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(s.ship_date)}</td><td style={{ whiteSpace: 'nowrap' }}>{s.project_code}</td>
                  <td className="fu-cell">{s.followup && <Badge c={s.followup.tone}>{s.followup.label}</Badge>}{s.followup?.preship && <> <Badge c="bw" icon="ti-alarm">Docs due</Badge></>}</td>
                  <td>{s.is_partial ? <Badge c="bp" icon="ti-git-branch">{s.shipped_count}/{s.consignment_count} shipped</Badge> : <Badge c="bn">Full dispatch</Badge>}</td>
                  <td>{s.doc_status === 'Completed' ? '—' : <DaysLeft d={s.days_left} />}</td>
                  <td><StatusBadge s={s.doc_status} /></td>
                </tr>
              ))}
              {data.length === 0 && <tr><td colSpan={11} className="empty">No sales orders match.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
