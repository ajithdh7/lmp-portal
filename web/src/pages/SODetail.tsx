import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Documents } from '../components/Documents';
import { ExportFollowup } from '../components/ExportFollowup';
import { aed, Badge, DaysLeft, Field, fmtDate, Loading, Modal, StatusBadge, useAction, useApi, usePage } from '../components/ui';
import type { SO, SOConsignment } from '../types';

const EXPORT_DOCS = ['Commercial Invoice', 'Packing List', 'BOE (Export Declaration)', 'Certificate of Origin', 'Bill of Lading / AWB'];

export function SODetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const { data: so, setData, error } = useApi<SO>(`/sos/${id}`);
  const { busy, run } = useAction();
  const [modal, setModal] = useState<Partial<SOConsignment> | null>(null);
  const [ship, setShip] = useState<{ bl_awb: string; etd: string; eta: string } | null>(null);
  const hasActs = (so?.activities?.length ?? 0) > 0;
  // Partial SOs run export activities per consignment, like one clearance per import consignment.
  const perCons = !!so?.is_partial && (so?.consignments?.length ?? 0) > 0;

  const start = async (consignment_id: number | null = null, seq?: number) => {
    const r = await run(() => api.post<SO>(`/sos/${id}/activities`, { consignment_id }), `✓ Export activities started for ${seq ? `consignment ${seq}` : so?.so_number}`);
    if (r) nav(`/export-activities/${id}${consignment_id ? `?c=${consignment_id}` : ''}`);
  };

  usePage(
    'Export — SO detail',
    <>
      {so && !perCons && !hasActs && can('export:record') && <button className="btn btn-p btn-sm" disabled={busy} onClick={() => start()}><i className="ti ti-file-check" />Start export activities</button>}
      {hasActs && <button className="btn btn-p btn-sm" onClick={() => nav(`/export-activities/${id}`)}><i className="ti ti-clipboard-list" />Manage export activities</button>}
      <button className="btn btn-sm" onClick={() => nav('/sos')}><i className="ti ti-list" />Back to queue</button>
    </>,
    [so, busy],
  );

  if (!so) return <Loading error={error} />;
  const cons = so.consignments ?? [];
  const editable = can('shipment:update');

  const save = async () => {
    if (!modal) return;
    const body = { boe: modal.boe ?? '', carrier: modal.carrier ?? '', qty_pct: modal.qty_pct ?? null, dispatch_date: modal.dispatch_date || null, weight: modal.weight ?? '' };
    const r = await run(() => (modal.id ? api.patch<SO>(`/sos/${id}/consignments/${modal.id}`, body) : api.post<SO>(`/sos/${id}/consignments`, body)),
      modal.id ? '✓ Consignment updated' : '✓ Consignment added');
    if (r) { setData(r); setModal(null); }
  };

  return (
    <>
      <div className="dg">
        <div className="df"><div className="dl">SO number</div><div className="dv">{so.so_number}</div></div>
        <div className="df"><div className="dl">Customer</div><div className="dv">{so.customer}</div></div>
        <div className="df"><div className="dl">Destination</div><div className="dv">{so.destination || '—'}</div></div>
        <div className="df"><div className="dl">Incoterms</div><div className="dv">{so.incoterms || '—'}</div></div>
        <div className="df"><div className="dl">SO value</div><div className="dv">{aed(so.value)}</div></div>
        <div className="df"><div className="dl">Project</div><div className="dv">{so.project_code || '—'}</div></div>
        <div className="df"><div className="dl">Required ship date</div><div className="dv">{fmtDate(so.ship_date)} {so.doc_status !== 'Completed' && <DaysLeft d={so.days_left} />}</div></div>
        <div className="df"><div className="dl">Doc status</div><div className="dv"><StatusBadge s={so.doc_status} /></div></div>
      </div>

      {so.followup && <ExportFollowup so={so} onChange={setData} />}

      <div className="section-title"><i className="ti ti-git-branch" /> {so.is_partial ? `Partial dispatch — ${cons.filter((c) => c.shipped).length}/${cons.length} shipped · ${cons.filter((c) => c.doc_status === 'Completed').length}/${cons.length} export activities completed` : 'Dispatch'}</div>
      {cons.map((c) => (
        <div className="seg" key={c.id}>
          <div className={`sn ${c.shipped ? 'done' : ''}`}>{c.seq}</div>
          <div style={{ flex: 1 }}>
            <div className="row" style={{ marginBottom: 5 }}>
              <span style={{ fontWeight: 600, fontSize: 12 }}>Consignment {c.seq}{c.qty_pct !== null && ` — ${c.qty_pct}%`}</span>
              {c.shipped ? <Badge c="bs" icon="ti-circle-check">Shipped</Badge> : <Badge c="bw" icon="ti-clock">Pending dispatch</Badge>}
              {perCons && <span className="small muted">Export activities:</span>}
              {perCons && <StatusBadge s={c.doc_status} />}
              {perCons && (() => {
                const n = (so.activities ?? []).filter((a) => a.so_consignment_id === c.id);
                return n.length
                  ? <span className="small muted">{n.filter((a) => a.status !== 'pending').length}/{n.length} steps · {aed(n.filter((a) => a.status === 'done').reduce((t, a) => t + (a.amount ?? 0), 0))}</span>
                  : null;
              })()}
            </div>
            <div className="seg-meta">
              <span><strong>BOE:</strong> {c.boe || '—'}</span><span><strong>Carrier:</strong> {c.carrier || '—'}</span>
              <span><strong>Dispatch:</strong> {fmtDate(c.dispatch_date)}</span><span><strong>Weight:</strong> {c.weight || '—'}</span>
              {c.booking_ref && <span><strong>Booking:</strong> {c.forwarder_name} · {c.booking_ref} · {c.vessel}</span>}
              {c.cutoff_date && <span><strong>Cut-off:</strong> {fmtDate(c.cutoff_date)}</span>}
              {c.etd && <span><strong>ETD → ETA:</strong> {fmtDate(c.etd)} → {fmtDate(c.eta)}</span>}
            </div>
          </div>
          <div className="row">
            {perCons && (so.activities ?? []).some((a) => a.so_consignment_id === c.id)
              ? <button className="btn btn-sm" onClick={() => nav(`/export-activities/${id}?c=${c.id}`)}><i className="ti ti-clipboard-list" />{c.doc_status === 'Completed' ? 'View activities' : 'Open activities'}</button>
              : perCons && can('export:record') && <button className="btn btn-p btn-sm" disabled={busy} onClick={() => start(c.id, c.seq)}><i className="ti ti-file-check" />Start export activities</button>}
          </div>
          {editable && (
            <div className="row">
              <button className="btn btn-sm" onClick={() => setModal(c)}><i className="ti ti-pencil" /></button>
              {!c.shipped && <button className="btn btn-s btn-sm" disabled={busy}
                onClick={async () => { const r = await run(() => api.patch<SO>(`/sos/${id}/consignments/${c.id}`, { shipped: true }), `✓ Consignment ${c.seq} marked as shipped`); if (r) setData(r); }}>
                <i className="ti ti-check" />Mark shipped</button>}
            </div>
          )}
        </div>
      ))}
      {cons.length === 0 && (
        <div className="seg">
          <div className={`sn ${so.shipped ? 'done' : ''}`}><i className="ti ti-package" /></div>
          <div style={{ flex: 1 }}>
            <div className="row" style={{ marginBottom: 5 }}>
              <span style={{ fontWeight: 600, fontSize: 12 }}>Full dispatch</span>
              {so.shipped ? <Badge c="bs" icon="ti-circle-check">Shipped</Badge> : <Badge c="bw" icon="ti-clock">Pending dispatch</Badge>}
            </div>
            <div className="seg-meta">
              <span><strong>Forwarder:</strong> {so.forwarder_name || '—'}</span><span><strong>Booking:</strong> {so.booking_ref || '—'}</span>
              <span><strong>Vessel:</strong> {so.vessel || '—'}</span><span><strong>BL/AWB:</strong> {so.bl_awb || '—'}</span>
              <span><strong>Cut-off:</strong> {fmtDate(so.cutoff_date)}</span><span><strong>ETD → ETA:</strong> {fmtDate(so.etd)} → {fmtDate(so.eta)}</span>
            </div>
          </div>
          {editable && (
            <div className="row">
              <button className="btn btn-sm" onClick={() => setShip({ bl_awb: so.bl_awb, etd: so.etd ?? '', eta: so.eta ?? '' })}><i className="ti ti-pencil" /></button>
              {!so.shipped && <button className="btn btn-s btn-sm" disabled={busy}
                onClick={async () => { const r = await run(() => api.patch<SO>(`/sos/${id}/shipment`, { shipped: true }), `✓ ${so.so_number} marked as shipped`); if (r) setData(r); }}>
                <i className="ti ti-check" />Mark shipped</button>}
            </div>
          )}
        </div>
      )}
      {cons.length === 0 && <p className="muted small" style={{ marginBottom: 8 }}>Add consignments to split this order into partial shipments.</p>}
      {editable && <button className="btn btn-sm" onClick={() => setModal({})}><i className="ti ti-plus" />Add consignment</button>}

      <div className="section-title">Export documents</div>
      <Documents<SO> owner={`/sos/${id}`} required={EXPORT_DOCS} docs={so.documents ?? []} canUpload={can('documents:upload')} onChange={setData} />

      {ship && (
        <Modal title={`Shipment details — ${so.so_number}`} onClose={() => setShip(null)}>
          <div className="fg2">
            <Field label="BL / AWB number"><input className="fi" value={ship.bl_awb} onChange={(e) => setShip({ ...ship, bl_awb: e.target.value })} /></Field>
            <Field label="ETD"><input className="fi" type="date" value={ship.etd} onChange={(e) => setShip({ ...ship, etd: e.target.value })} /></Field>
            <Field label="ETA"><input className="fi" type="date" value={ship.eta} onChange={(e) => setShip({ ...ship, eta: e.target.value })} /></Field>
          </div>
          <div className="actions">
            <button className="btn btn-sm" onClick={() => setShip(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy} onClick={async () => {
              const r = await run(() => api.patch<SO>(`/sos/${id}/shipment`, { bl_awb: ship.bl_awb, etd: ship.etd || null, eta: ship.eta || null }), '✓ Shipment updated');
              if (r) { setData(r); setShip(null); }
            }}>Save</button>
          </div>
        </Modal>
      )}
      {modal && (
        <Modal title={modal.id ? `Edit consignment ${modal.seq}` : 'Add consignment'} onClose={() => setModal(null)}>
          <div className="fg2">
            <Field label="Export BOE"><input className="fi" value={modal.boe ?? ''} onChange={(e) => setModal({ ...modal, boe: e.target.value })} /></Field>
            <Field label="Carrier"><input className="fi" value={modal.carrier ?? ''} onChange={(e) => setModal({ ...modal, carrier: e.target.value })} /></Field>
            <Field label="Share of order (%)"><input className="fi" type="number" min={0} max={100} value={modal.qty_pct ?? ''} onChange={(e) => setModal({ ...modal, qty_pct: e.target.value === '' ? null : Number(e.target.value) })} /></Field>
            <Field label="Dispatch date"><input className="fi" type="date" value={modal.dispatch_date ?? ''} onChange={(e) => setModal({ ...modal, dispatch_date: e.target.value })} /></Field>
            <Field label="Weight"><input className="fi" value={modal.weight ?? ''} onChange={(e) => setModal({ ...modal, weight: e.target.value })} /></Field>
          </div>
          <div className="actions">
            <button className="btn btn-sm" onClick={() => setModal(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy} onClick={save}>Save</button>
          </div>
        </Modal>
      )}
    </>
  );
}
