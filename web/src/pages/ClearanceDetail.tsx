import { useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Activities } from '../components/Activities';
import { aed, Alert, Badge, fmtDate, Loading, Progress, StatusBadge, useAction, useApi, usePage, pct } from '../components/ui';
import type { Clearance } from '../types';

export function ClearanceDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const { data: clr, setData, error, reload } = useApi<Clearance>(`/clearances/${id}`);
  const officers = useApi<{ id: number; name: string; role: string }[]>('/settings/users/officers').data ?? [];
  const { busy, run } = useAction();

  const acts = clr?.activities ?? [];
  const closed = acts.filter((a) => a.status !== 'pending').length;
  const allDone = acts.length > 0 && closed === acts.length;

  const complete = async () => {
    const r = await run(() => api.post<{ ref: string; project_code: string; total: number }>(`/clearances/${id}/complete`),
      (r) => `✓ ${r.ref} marked as Cleared — AED ${r.total.toLocaleString()} posted to ${r.project_code}`);
    if (r) reload();
  };

  usePage(
    'Clearance activities',
    <>
      {clr?.status === 'In Progress' && can('clearance:complete') && (
        <button className="btn btn-s btn-sm" disabled={!allDone || busy} title={allDone ? '' : 'Every step must be Done or N/A'} onClick={complete}>
          <i className="ti ti-circle-check" />Mark as Cleared
        </button>
      )}
      {clr?.status === 'Cleared' && <span className="bdg bs" style={{ padding: '6px 12px' }}><i className="ti ti-circle-check" />Clearance completed</span>}
    </>,
    [clr, busy, allDone],
  );

  if (!clr) return <Loading error={error} />;
  const progress = pct(closed, acts.length);

  return (
    <>
      <div className="bk" onClick={() => nav('/clearances')}><i className="ti ti-arrow-left" />Back to clearance list</div>
      <div className="hdr-card">
        <div><div className="lbl">Clearance ref</div><div className="val" style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent)' }}>{clr.ref}</div></div>
        {clr.source === 'FI' ? (
          <>
            <div><div className="lbl">Source free issue</div><div className="val" style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => nav(`/free-issues/${clr.fi_id}`)}>{clr.po_number}</div></div>
            <div><div className="lbl">Covers</div><div className="val">{clr.consignment_seq
              ? `Consignment ${clr.consignment_seq} of ${clr.consignment_total}${clr.consignment_qty != null ? ` · ${Number(clr.consignment_qty).toLocaleString('en-AE')} ${clr.uom}` : ''}`
              : `${Number(clr.quantity).toLocaleString('en-AE')} ${clr.uom} · invoice ${clr.invoice_ref}`}</div></div>
            <div><div className="lbl">Customer</div><div className="val">{clr.vendor}</div></div>
          </>
        ) : (
          <>
            <div><div className="lbl">Source PO</div><div className="val" style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => nav(`/pos/${clr.po_id}`)}>{clr.po_number}</div></div>
            <div><div className="lbl">Covers</div><div className="val">{clr.consignment_seq ? `Consignment ${clr.consignment_seq} of ${clr.consignment_total}` : 'Whole PO'}</div></div>
            <div><div className="lbl">Vendor</div><div className="val">{clr.vendor}</div></div>
          </>
        )}
        <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
          <div className="small muted" style={{ fontWeight: 600, marginBottom: 5 }}>{closed} of {acts.length} activities complete ({progress}%)</div>
          <Progress value={progress} width={200} />
        </div>
      </div>

      <div className="dg">
        <div className="df"><div className="dl">Incoterms</div><div className="dv">{clr.incoterms || '—'}</div></div>
        <div className="df"><div className="dl">Project code</div><div className="dv">{clr.project_code || '—'}</div></div>
        <div className="df">
          <div className="dl">Assigned officer</div>
          {can('clearance:record') && clr.status !== 'Cleared' ? (
            <select className="fi" style={{ marginTop: 2 }} value={clr.assigned_to ?? ''}
              onChange={async (e) => { await run(() => api.patch(`/clearances/${id}`, { assigned_to: e.target.value ? Number(e.target.value) : null }), 'Officer assigned'); reload(); }}>
              <option value="">Unassigned</option>
              {officers.filter((o) => o.role === 'customs' || o.role === 'admin').map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          ) : <div className="dv">{clr.assigned_to_name ?? '—'}</div>}
        </div>
        <div className="df"><div className="dl">Opened / cleared</div><div className="dv">{fmtDate(clr.created_at)} → {clr.cleared_at ? fmtDate(clr.cleared_at) : 'open'}</div></div>
      </div>

      {clr.consignment_seq && (
        <>
          <Alert tone="p" icon="ti-git-branch">
            {clr.source === 'FI' ? 'Free issue line in consignments' : 'Partial shipment'} — this clearance covers consignment {clr.consignment_seq} of {clr.consignment_total} of {clr.po_number} only.
            The other consignments are cleared under their own references.
          </Alert>
          <div className="seg" style={{ background: '#fff' }}>
            <div className="sn done">{clr.consignment_seq}</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 5 }}>Consignment {clr.consignment_seq}{clr.qty_pct != null && ` — ${clr.qty_pct}% of order`}{clr.consignment_qty != null && ` — ${Number(clr.consignment_qty).toLocaleString('en-AE')} ${clr.uom}`}</div>
              <div className="seg-meta">
                <span><strong>BL/AWB:</strong> {clr.bl_awb || '—'}</span><span><strong>Vessel:</strong> {clr.vessel || '—'}</span>
                <span><strong>Arrived:</strong> {fmtDate(clr.arrived_at)}</span><span><strong>Weight:</strong> {clr.weight || '—'}</span>
              </div>
            </div>
          </div>
          {(clr.siblings?.length ?? 0) > 0 && (
            <div className="card">
              <div className="ct" style={{ marginBottom: 8 }}>Other clearances on {clr.po_number}</div>
              <table>
                <tbody>
                  {clr.siblings!.map((s) => (
                    <tr key={s.id} className="cl" onClick={() => nav(`/clearances/${s.id}`)}>
                      <td className="link">{s.ref}</td>
                      <td>{s.consignment_seq ? `Consignment ${s.consignment_seq}${s.bl_awb ? ` · ${s.bl_awb}` : ''}` : 'Whole PO'}</td>
                      <td className="small muted">{s.closed_steps}/{s.total_steps} steps</td>
                      <td className="num">{aed(s.total_cost)}</td>
                      <td><StatusBadge s={s.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {clr.source === 'FI' && <Alert tone="p" icon="ti-gift">Free issue material: customer-supplied, no SAP purchase order. Agent {clr.agent_name || 'not set'}{clr.pl_ref ? ` · PL ${clr.pl_ref}` : ''}. Costs post to project {clr.project_code} under {clr.po_number}.</Alert>}
      {clr.status === 'Cleared' && <Alert tone="s" icon="ti-lock">Cleared and costs posted to {clr.project_code}. Activities are locked.</Alert>}
      {!can('clearance:record') && clr.status !== 'Cleared' && <Alert tone="a" icon="ti-eye">You can view this clearance. Customs Officers and Admins record the activities.</Alert>}

      <div className="section-title first">Clearance activities — {acts.length} steps <Badge c="bn">{clr.status}</Badge></div>
      <Activities
        activities={acts}
        canRecord={can('clearance:record')}
        locked={clr.status === 'Cleared'}
        totalLabel="Total clearance cost"
        onSaved={(a) => setData({ ...clr, activities: acts.map((x) => (x.id === a.id ? a : x)) })}
      />
    </>
  );
}
