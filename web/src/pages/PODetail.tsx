import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Documents } from '../components/Documents';
import { ShipmentFollowup } from '../components/Followup';
import { aed, Alert, Badge, Field, fmtDate, Loading, Modal, Progress, ShipBadge, StatusBadge, useAction, useApi, usePage, pct } from '../components/ui';
import type { PO, POConsignment } from '../types';
import { Link } from 'react-router';

const IMPORT_DOCS = ['Commercial Invoice', 'Packing List', 'Bill of Lading / AWB', 'Certificate of Origin'];

export function PODetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const { data: po, setData, error } = useApi<PO>(`/pos/${id}`);
  const { busy, run } = useAction();
  const [consModal, setConsModal] = useState<Partial<POConsignment> | null>(null);
  const [shipStatus, setShipStatus] = useState<string | null>(null);
  const [shipEdit, setShipEdit] = useState<{ bl_awb: string; vessel: string; etd: string; eta: string; ship_date: string } | null>(null);

  const anyArrived = !!po?.consignments?.some((c) => c.arrived);
  const readyCons = po?.is_partial ? (po.consignments ?? []).filter((c) => c.arrived && !c.clearance_id) : [];
  // Full shipment: one clearance for the whole PO. Partial: one per arrived consignment (buttons on each consignment).
  const canConvertWhole = !!po && !po.is_partial && po.ship_status === 'Arrived' && po.clearance_count === 0 && can('clearance:create');

  const convert = async (consignment?: POConsignment) => {
    const r = await run(
      () => api.post<{ id: number; ref: string }>(`/pos/${id}/clearance`, consignment ? { consignment_id: consignment.id } : {}),
      (r) => `✓ Clearance ${r.ref} created${consignment ? ` for consignment ${consignment.seq}` : ''} — activities ready for Customs`,
    );
    if (r) nav(`/clearances/${r.id}`);
  };

  usePage(
    'Import — PO detail',
    <>
      {canConvertWhole && <button className="btn btn-p btn-sm" disabled={busy} onClick={() => convert()}><i className="ti ti-file-check" />Convert to clearance</button>}
      {po?.whole_clearance_id && !po.is_partial && <button className="btn btn-p btn-sm" onClick={() => nav(`/clearances/${po.whole_clearance_id}`)}><i className="ti ti-clipboard-list" />View clearance activities</button>}
      <button className="btn btn-sm" onClick={() => nav('/pos')}><i className="ti ti-list" />Back to queue</button>
    </>,
    [po, busy],
  );

  if (!po) return <Loading error={error} />;
  const cons = po.consignments ?? [];
  const arrived = cons.filter((c) => c.arrived).length;
  const progress = po.is_partial ? pct(arrived, cons.length) : po.ship_status === 'Arrived' ? 100 : 0;
  const editable = can('shipment:update');

  const steps: [string, 'done' | 'active' | 'pending'][] = [
    ['Upload', 'done'],
    ['PO Queue', 'done'],
    ['Shipment', po.ship_status === 'Arrived' || anyArrived ? 'done' : 'active'],
    ['Clearance', po.clearance_status === 'Cleared' ? 'done' : po.clearance_count > 0 ? 'active' : 'pending'],
    ['Cleared', po.clearance_status === 'Cleared' ? 'done' : 'pending'],
  ];

  const patchCons = async (c: POConsignment, body: object, msg: string) => {
    const r = await run(() => api.patch<PO>(`/pos/${id}/consignments/${c.id}`, body), msg);
    if (r) setData(r);
  };

  const saveCons = async () => {
    if (!consModal) return;
    const body = { bl_awb: consModal.bl_awb ?? '', vessel: consModal.vessel ?? '', qty_pct: consModal.qty_pct ?? null, eta: consModal.eta || null, weight: consModal.weight ?? '',
      etd: consModal.etd || null, ship_date: consModal.ship_date || null };
    const r = await run(
      () => (consModal.id ? api.patch<PO>(`/pos/${id}/consignments/${consModal.id}`, body) : api.post<PO>(`/pos/${id}/consignments`, body)),
      consModal.id ? '✓ Consignment updated' : '✓ Consignment added',
    );
    if (r) { setData(r); setConsModal(null); }
  };

  return (
    <>
      {canConvertWhole && <Alert tone="a" icon="ti-info-circle">This PO has arrived. Click <strong>Convert to clearance</strong> above to start the customs clearance workflow.</Alert>}
      {readyCons.length > 0 && can('clearance:create') && (
        <Alert tone="a" icon="ti-info-circle">
          Partial shipment: each consignment is cleared separately with its own clearance reference, steps and costs.{' '}
          {readyCons.length === 1 ? `Consignment ${readyCons[0].seq} has` : `Consignments ${readyCons.map((c) => c.seq).join(', ')} have`} arrived and can be converted below.
        </Alert>
      )}
      {!po.is_partial && po.whole_clearance_id && (
        <Alert tone="s" icon="ti-circle-check">
          Clearance record <strong>{po.whole_clearance_ref}</strong> is {po.clearance_status === 'Cleared' ? 'cleared' : 'active'}.{' '}
          <span className="lnk" onClick={() => nav(`/clearances/${po.whole_clearance_id}`)}>Open clearance activities →</span>
        </Alert>
      )}

      <div className="workflow-steps">
        {steps.map(([l, s], i) => <div key={l} className={`ws ${s}`}><div className="ws-num">{i + 1}</div>{l}</div>)}
      </div>

      <div className="dg">
        <div className="df"><div className="dl">PO number</div><div className="dv">{po.po_number}</div></div>
        <div className="df"><div className="dl">Vendor</div><div className="dv">{po.vendor}</div></div>
        <div className="df"><div className="dl">Incoterms</div><div className="dv">{po.incoterms || '—'}</div></div>
        <div className="df"><div className="dl">PO value</div><div className="dv">{aed(po.value)}{po.currency !== 'AED' && ` (${po.currency})`}</div></div>
        <div className="df"><div className="dl">PO date / expected delivery</div><div className="dv">{fmtDate(po.po_date)} → {fmtDate(po.eta)}</div></div>
        <div className="df"><div className="dl">Project code / tax code</div><div className="dv">{po.project_code || '—'} · {po.tax_code}</div></div>
        <div className="df"><div className="dl">Clearance status</div><div className="dv"><StatusBadge s={po.clearance_status} /></div></div>
        <div className="df"><div className="dl">Clearance {po.is_partial ? 'refs' : 'ref'}</div><div className="dv">{po.clearances?.length ? po.clearances.map((c) => c.ref).join(', ') : '—'}</div></div>
      </div>

      {po.followup && <ShipmentFollowup po={po} onChange={setData} />}

      {po.is_partial ? (
        <>
          <div className="section-title"><i className="ti ti-git-branch" /> Partial shipment — {arrived}/{cons.length} consignments arrived</div>
          <div style={{ marginBottom: 12 }}>
            <div className="row muted small" style={{ justifyContent: 'space-between', marginBottom: 5 }}><span>Overall receipt progress</span><strong>{progress}%</strong></div>
            <Progress value={progress} />
          </div>
          {cons.map((c) => (
            <div className="seg" key={c.id}>
              <div className={`sn ${c.arrived ? 'done' : ''}`}>{c.seq}</div>
              <div style={{ flex: 1 }}>
                <div className="row" style={{ marginBottom: 5 }}>
                  <span style={{ fontWeight: 600, fontSize: 12 }}>Consignment {c.seq}{c.qty_pct !== null && ` — ${c.qty_pct}% of order`}</span>
                  {c.arrived ? <Badge c="bs" icon="ti-circle-check">Arrived</Badge> : <Badge c="bw" icon="ti-ship">In transit</Badge>}
                  {c.clearance_id
                    ? <Link to={`/clearances/${c.clearance_id}`}><Badge c={c.clearance_status === 'Cleared' ? 'bs' : 'ba'} icon="ti-file-check">{c.clearance_ref} · {c.clearance_status}</Badge></Link>
                    : c.arrived && <Badge c="bn">Clearance not started</Badge>}
                </div>
                <div className="seg-meta">
                  <span><strong>BL/AWB:</strong> {c.bl_awb || '—'}</span><span><strong>Vessel:</strong> {c.vessel || '—'}</span>
                  <span><strong>ETD:</strong> {fmtDate(c.etd)}</span><span><strong>ETA:</strong> {fmtDate(c.eta)}</span><span><strong>Weight:</strong> {c.weight || '—'}</span>
                </div>
              </div>
              <div className="row">
                {c.arrived && !c.clearance_id && can('clearance:create') && (
                  <button className="btn btn-p btn-sm" disabled={busy} onClick={() => convert(c)}><i className="ti ti-file-check" />Convert to clearance</button>
                )}
                {editable && <button className="btn btn-sm" onClick={() => setConsModal(c)} title="Edit consignment"><i className="ti ti-pencil" /></button>}
                {editable && (c.arrived
                  ? !c.clearance_id && <button className="btn btn-sm" disabled={busy} onClick={() => patchCons(c, { arrived: false }, 'Consignment set back to in transit')}>Undo</button>
                  : <button className="btn btn-s btn-sm" disabled={busy} onClick={() => patchCons(c, { arrived: true }, `✓ Consignment ${c.seq} marked as arrived`)}><i className="ti ti-check" />Mark arrived</button>)}
              </div>
            </div>
          ))}
          {editable && <button className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => setConsModal({})}><i className="ti ti-plus" />Add consignment</button>}
        </>
      ) : (
        <>
          <div className="section-title">Shipment details</div>
          <div className="seg-meta" style={{ marginBottom: 10 }}>
            <span><strong>BL/AWB:</strong> {po.bl_awb || '—'}</span><span><strong>Vessel / flight:</strong> {po.vessel || '—'}</span>
            <span><strong>Shipped:</strong> {fmtDate(po.ship_date)}</span><span><strong>ETD:</strong> {fmtDate(po.etd)}</span><span><strong>ETA:</strong> {fmtDate(po.eta)}</span>
          </div>
          <div className="row" style={{ marginBottom: 14 }}>
            <ShipBadge s={po.ship_status} />
            {editable && (
              <>
                <select className="fi" style={{ width: 180 }} value={shipStatus ?? po.ship_status} onChange={(e) => setShipStatus(e.target.value)}>
                  <option>Pending</option><option>In Transit</option><option>Arrived</option>
                </select>
                <button className="btn btn-sm" disabled={busy || !shipStatus || shipStatus === po.ship_status}
                  onClick={async () => { const r = await run(() => api.patch<PO>(`/pos/${id}/shipment`, { ship_status: shipStatus }), '✓ Shipment status updated'); if (r) { setData(r); setShipStatus(null); } }}>
                  Update status
                </button>
                <button className="btn btn-sm" onClick={() => setShipEdit({ bl_awb: po.bl_awb, vessel: po.vessel, etd: po.etd ?? '', eta: po.eta ?? '', ship_date: po.ship_date ?? '' })}><i className="ti ti-pencil" />Edit details</button>
                <button className="btn btn-sm" disabled={busy} onClick={async () => { const r = await run(() => api.post<PO>(`/pos/${id}/split`), 'Converted to partial shipment'); if (r) setData(r); }}>
                  <i className="ti ti-git-branch" />Split to partial
                </button>
              </>
            )}
          </div>
        </>
      )}

      {(po.clearances?.length ?? 0) > 0 && (
        <>
          <div className="section-title"><i className="ti ti-file-check" /> Clearances for this PO</div>
          <div className="card flush" style={{ marginBottom: 0 }}>
            <table>
              <thead><tr><th>Clearance ref</th><th>Covers</th><th>Officer</th><th>Opened</th><th>Steps</th><th className="num">Cost</th><th>Status</th></tr></thead>
              <tbody>
                {po.clearances!.map((c) => (
                  <tr key={c.id} className="cl" onClick={() => nav(`/clearances/${c.id}`)}>
                    <td className="link">{c.ref}</td>
                    <td>{c.consignment_seq ? `Consignment ${c.consignment_seq}${c.bl_awb ? ` · ${c.bl_awb}` : ''}` : 'Whole PO'}</td>
                    <td>{c.assigned_to_name ?? '—'}</td>
                    <td>{fmtDate(c.created_at)}</td>
                    <td><div className="row"><Progress value={pct(c.closed_steps, c.total_steps)} width={70} /><span className="small muted">{c.closed_steps}/{c.total_steps}</span></div></td>
                    <td className="num" style={{ fontWeight: 600 }}>{aed(c.total_cost)}</td>
                    <td><StatusBadge s={c.status} /></td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={5} style={{ fontWeight: 700 }}>Total clearance cost for {po.po_number}</td>
                  <td className="num" style={{ fontWeight: 700, color: 'var(--accent)' }}>{aed(po.clearances!.reduce((t, c) => t + c.total_cost, 0))}</td>
                  <td><StatusBadge s={po.clearance_status} /></td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="section-title">Documents</div>
      <Documents<PO> owner={`/pos/${id}`} required={IMPORT_DOCS} docs={po.documents ?? []} canUpload={can('documents:upload')} onChange={setData} />

      {shipEdit && (
        <Modal title="Edit shipment details" onClose={() => setShipEdit(null)}>
          <div className="fg2">
            <Field label="BL / AWB"><input className="fi" value={shipEdit.bl_awb} onChange={(e) => setShipEdit({ ...shipEdit, bl_awb: e.target.value })} /></Field>
            <Field label="Vessel / flight"><input className="fi" value={shipEdit.vessel} onChange={(e) => setShipEdit({ ...shipEdit, vessel: e.target.value })} /></Field>
            <Field label="Shipping date"><input className="fi" type="date" value={shipEdit.ship_date} onChange={(e) => setShipEdit({ ...shipEdit, ship_date: e.target.value })} /></Field>
            <Field label="ETD"><input className="fi" type="date" value={shipEdit.etd} onChange={(e) => setShipEdit({ ...shipEdit, etd: e.target.value })} /></Field>
            <Field label="ETA"><input className="fi" type="date" value={shipEdit.eta} onChange={(e) => setShipEdit({ ...shipEdit, eta: e.target.value })} /></Field>
          </div>
          <div className="actions">
            <button className="btn btn-sm" onClick={() => setShipEdit(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy} onClick={async () => {
              const r = await run(() => api.patch<PO>(`/pos/${id}/shipment`, { bl_awb: shipEdit.bl_awb, vessel: shipEdit.vessel, etd: shipEdit.etd || null, eta: shipEdit.eta || null, ship_date: shipEdit.ship_date || null }), '✓ Shipment details saved');
              if (r) { setData(r); setShipEdit(null); }
            }}>Save</button>
          </div>
        </Modal>
      )}

      {consModal && (
        <Modal title={consModal.id ? `Edit consignment ${consModal.seq}` : 'Add consignment'} onClose={() => setConsModal(null)}>
          <div className="fg2">
            <Field label="BL / AWB"><input className="fi" value={consModal.bl_awb ?? ''} onChange={(e) => setConsModal({ ...consModal, bl_awb: e.target.value })} /></Field>
            <Field label="Vessel / flight"><input className="fi" value={consModal.vessel ?? ''} onChange={(e) => setConsModal({ ...consModal, vessel: e.target.value })} /></Field>
            <Field label="Share of order (%)"><input className="fi" type="number" min={0} max={100} value={consModal.qty_pct ?? ''} onChange={(e) => setConsModal({ ...consModal, qty_pct: e.target.value === '' ? null : Number(e.target.value) })} /></Field>
            <Field label="ETD"><input className="fi" type="date" value={consModal.etd ?? ''} onChange={(e) => setConsModal({ ...consModal, etd: e.target.value })} /></Field>
            <Field label="ETA"><input className="fi" type="date" value={consModal.eta ?? ''} onChange={(e) => setConsModal({ ...consModal, eta: e.target.value })} /></Field>
            <Field label="Shipping date"><input className="fi" type="date" value={consModal.ship_date ?? ''} onChange={(e) => setConsModal({ ...consModal, ship_date: e.target.value })} /></Field>
            <Field label="Weight"><input className="fi" value={consModal.weight ?? ''} placeholder="e.g. 4,200 kg" onChange={(e) => setConsModal({ ...consModal, weight: e.target.value })} /></Field>
          </div>
          <div className="actions">
            <button className="btn btn-sm" onClick={() => setConsModal(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy} onClick={saveCons}>Save</button>
          </div>
        </Modal>
      )}
    </>
  );
}
