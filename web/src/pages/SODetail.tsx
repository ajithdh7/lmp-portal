import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Documents } from '../components/Documents';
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
  const hasActs = (so?.activities?.length ?? 0) > 0;

  const start = async () => {
    const r = await run(() => api.post<SO>(`/sos/${id}/activities`), `✓ Export activities started for ${so?.so_number}`);
    if (r) nav(`/export-activities/${id}`);
  };

  usePage(
    'Export — SO detail',
    <>
      {so && !hasActs && can('export:record') && <button className="btn btn-p btn-sm" disabled={busy} onClick={start}><i className="ti ti-file-check" />Start export activities</button>}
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

      <div className="section-title first"><i className="ti ti-git-branch" /> {so.is_partial ? `Partial dispatch — ${cons.filter((c) => c.shipped).length}/${cons.length} consignments shipped` : 'Dispatch'}</div>
      {cons.map((c) => (
        <div className="seg" key={c.id}>
          <div className={`sn ${c.shipped ? 'done' : ''}`}>{c.seq}</div>
          <div style={{ flex: 1 }}>
            <div className="row" style={{ marginBottom: 5 }}>
              <span style={{ fontWeight: 600, fontSize: 12 }}>Consignment {c.seq}{c.qty_pct !== null && ` — ${c.qty_pct}%`}</span>
              {c.shipped ? <Badge c="bs" icon="ti-circle-check">Shipped</Badge> : <Badge c="bw" icon="ti-clock">Pending dispatch</Badge>}
            </div>
            <div className="seg-meta">
              <span><strong>BOE:</strong> {c.boe || '—'}</span><span><strong>Carrier:</strong> {c.carrier || '—'}</span>
              <span><strong>Dispatch:</strong> {fmtDate(c.dispatch_date)}</span><span><strong>Weight:</strong> {c.weight || '—'}</span>
            </div>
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
      {cons.length === 0 && <p className="muted small" style={{ marginBottom: 8 }}>Full dispatch. Add consignments to split this order into partial shipments.</p>}
      {editable && <button className="btn btn-sm" onClick={() => setModal({})}><i className="ti ti-plus" />Add consignment</button>}

      <div className="section-title">Export documents</div>
      <Documents<SO> owner={`/sos/${id}`} required={EXPORT_DOCS} docs={so.documents ?? []} canUpload={can('documents:upload')} onChange={setData} />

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
