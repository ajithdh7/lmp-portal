import { useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Activities } from '../components/Activities';
import { aed, Alert, Badge, DaysLeft, Loading, Progress, StatusBadge, useAction, useApi, usePage, pct } from '../components/ui';
import type { ExportUnit, SO } from '../types';

export function ExportActivities() {
  const { id } = useParams();
  return id ? <ExportDetail id={id} /> : <ExportOverview />;
}

function ExportOverview() {
  usePage('Export activities');
  const nav = useNavigate();
  const { data, error } = useApi<ExportUnit[]>('/sos/export-units');
  if (!data) return <Loading error={error} />;
  return (
    <>
      {data.length === 0 && <Alert tone="a" icon="ti-info-circle">No export activities started yet. Open an SO from the <span className="lnk" onClick={() => nav('/sos')}>SO queue</span> and click "Start export activities".</Alert>}
      <div className="card flush">
        <table>
          <thead><tr><th>SO number</th><th>Shipment</th><th>Customer</th><th>Destination</th><th>Project</th><th>Days left</th><th>Progress</th><th className="num">Total cost</th><th>Status</th></tr></thead>
          <tbody>
            {data.map((u) => (
              <tr key={`${u.so_id}-${u.consignment_id ?? 0}`} className="cl" onClick={() => nav(`/export-activities/${u.so_id}${u.consignment_id ? `?c=${u.consignment_id}` : ''}`)}>
                <td className="link" style={{ whiteSpace: 'nowrap' }}>{u.so_number}</td>
                <td>{u.consignment_seq ? <Badge c="bp" icon="ti-git-branch">{`Consignment ${u.consignment_seq} of ${u.consignment_total}`}</Badge> : <span className="muted small">Whole SO</span>}</td>
                <td>{u.customer}</td><td>{u.destination}</td><td>{u.project_code}</td>
                <td>{u.doc_status === 'Completed' ? '—' : <DaysLeft d={u.days_left} />}</td>
                <td><div className="row"><Progress value={pct(u.closed_steps, u.total_steps)} width={90} /><span className="small muted" style={{ fontWeight: 600 }}>{u.closed_steps}/{u.total_steps}</span></div></td>
                <td className="num" style={{ fontWeight: 600 }}>{aed(u.total_cost)}</td>
                <td><StatusBadge s={u.doc_status} /></td>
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
  const [params, setParams] = useSearchParams();
  const { can } = useAuth();
  const { data: so, setData, error, reload } = useApi<SO>(`/sos/${id}`);
  const { busy, run } = useAction();
  const cons = so?.consignments ?? [];
  const perCons = !!so?.is_partial && cons.length > 0;
  // A partial SO runs one set of export steps per consignment; pick which one is shown.
  const cid = perCons ? Number(params.get('c')) || cons.find((c) => so!.activities?.some((a) => a.so_consignment_id === c.id))?.id || cons[0].id : null;
  const unit = perCons ? cons.find((c) => c.id === cid) ?? null : null;
  const acts = (so?.activities ?? []).filter((a) => (a.so_consignment_id ?? null) === (cid ?? null));
  const status = unit ? unit.doc_status : so?.doc_status;
  const closed = acts.filter((a) => a.status !== 'pending').length;
  const allDone = acts.length > 0 && closed === acts.length;
  const label = unit ? `consignment ${unit.seq}` : so?.so_number;

  const start = async () => {
    const r = await run(() => api.post<SO>(`/sos/${id}/activities`, { consignment_id: cid }), `✓ Export activities started for ${label}`);
    if (r) setData(r);
  };

  usePage(
    'Export activities',
    <>
      {so && status !== 'Completed' && acts.length > 0 && can('export:complete') && (
        <button className="btn btn-s btn-sm" disabled={!allDone || busy} title={allDone ? '' : 'Every step must be Done or N/A'}
          onClick={async () => {
            const r = await run(() => api.post<{ total: number; project_code: string; ref: string; so_status: string }>(`/sos/${id}/complete`, { consignment_id: cid }),
              (r) => `✓ ${r.ref} completed — AED ${r.total.toLocaleString()} posted to ${r.project_code}${unit ? ` · SO now ${r.so_status}` : ''}`);
            if (r) reload();
          }}>
          <i className="ti ti-circle-check" />{unit ? `Complete consignment ${unit.seq}` : 'Complete export'}
        </button>
      )}
      {status === 'Completed' && <span className="bdg bs" style={{ padding: '6px 12px' }}><i className="ti ti-circle-check" />{unit ? `Consignment ${unit.seq} completed` : 'Export completed'}</span>}
    </>,
    [so, busy, allDone, cid],
  );

  if (!so) return <Loading error={error} />;
  const progress = pct(closed, acts.length);
  const unitCost = (c: number | null) => (so.activities ?? []).filter((a) => (a.so_consignment_id ?? null) === c && a.status === 'done').reduce((t, a) => t + (a.amount ?? 0), 0);

  return (
    <>
      <div className="bk" onClick={() => nav(`/sos/${id}`)}><i className="ti ti-arrow-left" />Back to SO detail</div>
      <div className="hdr-card">
        <div><div className="lbl">SO</div><div className="val" style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent)' }}>{so.so_number}{unit && <span style={{ color: 'var(--text)' }}> / C{unit.seq}</span>}</div></div>
        <div><div className="lbl">Shipment</div><div className="val">{unit ? `Consignment ${unit.seq} of ${cons.length}${unit.qty_pct !== null ? ` · ${unit.qty_pct}%` : ''}` : 'Whole SO'}</div></div>
        <div><div className="lbl">Customer</div><div className="val">{so.customer}{so.destination && ` — ${so.destination}`}</div></div>
        <div><div className="lbl">Project</div><div className="val">{so.project_code || '—'}</div></div>
        <div><div className="lbl">SO status</div><div className="val"><StatusBadge s={so.doc_status} /></div></div>
        <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
          <div className="small muted" style={{ fontWeight: 600, marginBottom: 5 }}>{closed}/{acts.length} complete ({progress}%)</div>
          <Progress value={progress} width={180} />
        </div>
      </div>
      {perCons && (
        <div className="unit-tabs">
          {cons.map((c) => {
            const n = (so.activities ?? []).filter((a) => a.so_consignment_id === c.id);
            return (
              <button key={c.id} className={`unit-tab ${c.id === cid ? 'on' : ''}`} onClick={() => setParams({ c: String(c.id) })}>
                <div className="t">Consignment {c.seq}{c.qty_pct !== null && <span className="muted"> · {c.qty_pct}%</span>}</div>
                <div className="m"><StatusBadge s={c.doc_status} /> <span>{n.length ? `${n.filter((a) => a.status !== 'pending').length}/${n.length} steps · ${aed(unitCost(c.id))}` : 'Not started'}</span></div>
              </button>
            );
          })}
        </div>
      )}
      {acts.length === 0 && (
        <Alert tone="a" icon="ti-info-circle">
          Export activities have not been started for {unit ? `consignment ${unit.seq}` : 'this SO'}.{' '}
          {can('export:record') ? <button className="btn btn-p btn-sm" style={{ marginLeft: 8 }} disabled={busy} onClick={start}><i className="ti ti-file-check" />Start export activities{unit ? ` for consignment ${unit.seq}` : ''}</button>
            : <span className="lnk" onClick={() => nav(`/sos/${id}`)}>Open the SO →</span>}
        </Alert>
      )}
      {status === 'Completed' && <Alert tone="s" icon="ti-lock">{unit ? `Consignment ${unit.seq} completed` : 'Completed'} and costs posted to {so.project_code}. Activities are locked.</Alert>}
      {acts.length > 0 && <Activities
        activities={acts}
        canRecord={can('export:record')}
        locked={status === 'Completed'}
        totalLabel={unit ? `Export cost · consignment ${unit.seq}` : 'Total export cost'}
        onSaved={(a) => setData({
          ...so,
          doc_status: so.doc_status === 'Not Started' ? 'In Progress' : so.doc_status,
          consignments: cons.map((c) => (c.id === cid && c.doc_status === 'Not Started' ? { ...c, doc_status: 'In Progress' } : c)),
          activities: (so.activities ?? []).map((x) => (x.id === a.id ? { ...a, so_consignment_id: x.so_consignment_id } : x)),
        })}
      />}
    </>
  );
}
