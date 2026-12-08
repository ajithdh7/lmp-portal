import { useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Activities } from '../components/Activities';
import { aed, Alert, DaysLeft, Loading, Progress, StatusBadge, useAction, useApi, usePage, pct } from '../components/ui';
import type { SO } from '../types';

export function ExportActivities() {
  const { id } = useParams();
  return id ? <ExportDetail id={id} /> : <ExportOverview />;
}

function ExportOverview() {
  usePage('Export activities');
  const nav = useNavigate();
  const { data, error } = useApi<SO[]>('/sos?filter=with-activities');
  if (!data) return <Loading error={error} />;
  return (
    <>
      {data.length === 0 && <Alert tone="a" icon="ti-info-circle">No export activities started yet. Open an SO from the <span className="lnk" onClick={() => nav('/sos')}>SO queue</span> and click "Start export activities".</Alert>}
      <div className="card flush">
        <table>
          <thead><tr><th>SO number</th><th>Customer</th><th>Destination</th><th>Project</th><th>Days left</th><th>Progress</th><th className="num">Total cost</th><th>Status</th></tr></thead>
          <tbody>
            {data.map((s) => (
              <tr key={s.id} className="cl" onClick={() => nav(`/export-activities/${s.id}`)}>
                <td className="link">{s.so_number}</td><td>{s.customer}</td><td>{s.destination}</td><td>{s.project_code}</td>
                <td>{s.doc_status === 'Completed' ? '—' : <DaysLeft d={s.days_left} />}</td>
                <td><div className="row"><Progress value={pct(s.closed_steps, s.total_steps)} width={90} /><span className="small muted" style={{ fontWeight: 600 }}>{s.closed_steps}/{s.total_steps}</span></div></td>
                <td className="num" style={{ fontWeight: 600 }}>{aed(s.total_cost)}</td>
                <td><StatusBadge s={s.doc_status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function ExportDetail({ id }: { id: string }) {
  const nav = useNavigate();
  const { can } = useAuth();
  const { data: so, setData, error, reload } = useApi<SO>(`/sos/${id}`);
  const { busy, run } = useAction();
  const acts = so?.activities ?? [];
  const closed = acts.filter((a) => a.status !== 'pending').length;
  const allDone = acts.length > 0 && closed === acts.length;

  usePage(
    'Export activities',
    <>
      {so && so.doc_status !== 'Completed' && acts.length > 0 && can('export:complete') && (
        <button className="btn btn-s btn-sm" disabled={!allDone || busy} title={allDone ? '' : 'Every step must be Done or N/A'}
          onClick={async () => { const r = await run(() => api.post<{ total: number; project_code: string }>(`/sos/${id}/complete`), (r) => `✓ Export ${so.so_number} completed — AED ${r.total.toLocaleString()} posted to ${r.project_code}`); if (r) reload(); }}>
          <i className="ti ti-circle-check" />Complete export
        </button>
      )}
      {so?.doc_status === 'Completed' && <span className="bdg bs" style={{ padding: '6px 12px' }}><i className="ti ti-circle-check" />Export completed</span>}
    </>,
    [so, busy, allDone],
  );

  if (!so) return <Loading error={error} />;
  const progress = pct(closed, acts.length);

  return (
    <>
      <div className="bk" onClick={() => nav(`/sos/${id}`)}><i className="ti ti-arrow-left" />Back to SO detail</div>
      <div className="hdr-card">
        <div><div className="lbl">SO</div><div className="val" style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent)' }}>{so.so_number}</div></div>
        <div><div className="lbl">Customer</div><div className="val">{so.customer}{so.destination && ` — ${so.destination}`}</div></div>
        <div><div className="lbl">Project</div><div className="val">{so.project_code || '—'}</div></div>
        <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
          <div className="small muted" style={{ fontWeight: 600, marginBottom: 5 }}>{closed}/{acts.length} complete ({progress}%)</div>
          <Progress value={progress} width={180} />
        </div>
      </div>
      {acts.length === 0 && <Alert tone="a" icon="ti-info-circle">Export activities have not been started for this SO. <span className="lnk" onClick={() => nav(`/sos/${id}`)}>Open the SO →</span></Alert>}
      {so.doc_status === 'Completed' && <Alert tone="s" icon="ti-lock">Completed and costs posted to {so.project_code}. Activities are locked.</Alert>}
      <Activities
        activities={acts}
        canRecord={can('export:record')}
        locked={so.doc_status === 'Completed'}
        totalLabel="Total export cost"
        onSaved={(a) => setData({ ...so, doc_status: so.doc_status === 'Not Started' ? 'In Progress' : so.doc_status, activities: acts.map((x) => (x.id === a.id ? a : x)) })}
      />
    </>
  );
}
