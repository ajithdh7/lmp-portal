import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Documents } from '../components/Documents';
import { aed, Alert, Badge, Field, fmtDate, Loading, Modal, Progress, ShipBadge, StatusBadge, useAction, useApi, usePage, pct } from '../components/ui';
import type { PO, POConsignment } from '../types';

const IMPORT_DOCS = ['Commercial Invoice', 'Packing List', 'Bill of Lading / AWB', 'Certificate of Origin'];

export function PODetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const { data: po, setData, error } = useApi<PO>(`/pos/${id}`);
  const { busy, run } = useAction();
  const [consModal, setConsModal] = useState<Partial<POConsignment> | null>(null);
  const [shipStatus, setShipStatus] = useState<string | null>(null);

  const anyArrived = !!po?.consignments?.some((c) => c.arrived);
  const canConvert = !!po && (po.ship_status === 'Arrived' || anyArrived) && !po.clearance_id && can('clearance:create');

  const convert = async () => {
    const r = await run(() => api.post<{ id: number; ref: string }>(`/pos/${id}/clearance`), (r) => `✓ Clearance ${r.ref} created — activities ready for Customs`);
    if (r) nav(`/clearances/${r.id}`);
  };

  usePage(
    'Import — PO detail',
    <>
      {canConvert && <button className="btn btn-p btn-sm" disabled={busy} onClick={convert}><i className="ti ti-file-check" />Convert to clearance</button>}
      {po?.clearance_id && <button className="btn btn-p btn-sm" onClick={() => nav(`/clearances/${po.clearance_id}`)}><i className="ti ti-clipboard-list" />View clearance activities</button>}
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
    ['Clearance', po.clearance_status === 'Cleared' ? 'done' : po.clearance_status === 'In Progress' ? 'active' : 'pending'],
    ['Cleared', po.clearance_status === 'Cleared' ? 'done' : 'pending'],
  ];

  const patchCons = async (c: POConsignment, body: object, msg: string) => {
    const r = await run(() => api.patch<PO>(`/pos/${id}/consignments/${c.id}`, body), msg);
    if (r) setData(r);
  };

  const saveCons = async () => {
    if (!consModal) return;
    const body = { bl_awb: consModal.bl_awb ?? '', vessel: consModal.vessel ?? '', qty_pct: consModal.qty_pct ?? null, eta: consModal.eta || null, weight: consModal.weight ?? '' };
    const r = await run(
      () => (consModal.id ? api.patch<PO>(`/pos/${id}/consignments/${consModal.id}`, body) : api.post<PO>(`/pos/${id}/consignments`, body)),
      consModal.id ? '✓ Consignment updated' : '✓ Consignment added',
    );
    if (r) { setData(r); setConsModal(null); }
  };

  return (
    <>
      {canConvert && <Alert tone="a" icon="ti-info-circle">This PO {po.ship_status === 'Arrived' ? 'has arrived' : 'has arrived consignments'}. Click <strong>Convert to clearance</strong> above to start the customs clearance workflow.</Alert>}
      {po.clearance_id && (
        <Alert tone="s" icon="ti-circle-check">
          Clearance record <strong>{po.clearance_ref}</strong> is {po.clearance_status === 'Cleared' ? 'cleared' : 'active'}.{' '}
          <span className="lnk" onClick={() => nav(`/clearances/${po.clearance_id}`)}>Open clearance activities →</span>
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
        <div className="df"><div className="dl">Clearance ref</div><div className="dv">{po.clearance_ref ?? '—'}</div></div>
      </div>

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
                </div>
                <div className="seg-meta">
                  <span><strong>BL/AWB:</strong> {c.bl_awb || '—'}</span><span><strong>Vessel:</strong> {c.vessel || '—'}</span>
                  <span><strong>ETA:</strong> {fmtDate(c.eta)}</span><span><strong>Weight:</strong> {c.weight || '—'}</span>
                </div>
              </div>
              {editable && (
                <div className="row">
                  <button className="btn btn-sm" onClick={() => setConsModal(c)}><i className="ti ti-pencil" /></button>
                  {c.arrived
                    ? <button className="btn btn-sm" disabled={busy || !!po.clearance_id} title={po.clearance_id ? 'Clearance already started' : ''} onClick={() => patchCons(c, { arrived: false }, 'Consignment set back to in transit')}>Undo</button>
                    : <button className="btn btn-s btn-sm" disabled={busy} onClick={() => patchCons(c, { arrived: true }, `✓ Consignment ${c.seq} marked as arrived`)}><i className="ti ti-check" />Mark arrived</button>}
                </div>
              )}
            </div>
          ))}
          {editable && <button className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => setConsModal({})}><i className="ti ti-plus" />Add consignment</button>}
        </>
      ) : (
        <>
          <div className="section-title">Shipment details</div>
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
                <button className="btn btn-sm" disabled={busy} onClick={async () => { const r = await run(() => api.post<PO>(`/pos/${id}/split`), 'Converted to partial shipment'); if (r) setData(r); }}>
                  <i className="ti ti-git-branch" />Split to partial
                </button>
              </>
            )}
          </div>
        </>
      )}

      <div className="section-title">Documents</div>
      <Documents<PO> owner={`/pos/${id}`} required={IMPORT_DOCS} docs={po.documents ?? []} canUpload={can('documents:upload')} onChange={setData} />

      {consModal && (
        <Modal title={consModal.id ? `Edit consignment ${consModal.seq}` : 'Add consignment'} onClose={() => setConsModal(null)}>
          <div className="fg2">
            <Field label="BL / AWB"><input className="fi" value={consModal.bl_awb ?? ''} onChange={(e) => setConsModal({ ...consModal, bl_awb: e.target.value })} /></Field>
            <Field label="Vessel / flight"><input className="fi" value={consModal.vessel ?? ''} onChange={(e) => setConsModal({ ...consModal, vessel: e.target.value })} /></Field>
            <Field label="Share of order (%)"><input className="fi" type="number" min={0} max={100} value={consModal.qty_pct ?? ''} onChange={(e) => setConsModal({ ...consModal, qty_pct: e.target.value === '' ? null : Number(e.target.value) })} /></Field>
            <Field label="ETA"><input className="fi" type="date" value={consModal.eta ?? ''} onChange={(e) => setConsModal({ ...consModal, eta: e.target.value })} /></Field>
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
