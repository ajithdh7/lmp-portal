import { useEffect, useState } from 'react';
import { api } from '../api';
import logo from '../assets/logo.png';
import { Alert, Field, fmtDate, Loading, Progress } from '../components/ui';

interface View {
  po_number: string; vendor: string; incoterms: string; consignment_seq: number | null; consignment_total: number;
  status: string; expired: boolean; expires_at: string; review_note: string;
  ship_date: string | null; bl_awb: string; etd: string | null; eta: string | null; vessel: string; mode: string; supplier_note: string; submitted_at: string | null;
  files: { id: number; doc_type: string; original_name: string; size_bytes: number }[]; max_total_mb: number; max_total_bytes: number; used_bytes: number; doc_types: string[];
}

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.csv';
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : b === 0 ? '0 KB' : `${Math.max(1, Math.round(b / 1024))} KB`);

/** FR-IMP-004: the supplier submits shipping details for one shipment through a private link. */
export function SupplierPortal({ token }: { token: string }) {
  const [v, setV] = useState<View | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState({ ship_date: '', bl_awb: '', etd: '', eta: '', mode: 'Sea', vessel: '', supplier_note: '' });
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [docType, setDocType] = useState('Bill of Lading / AWB');
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const attach = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file || !v) return;
    setFileErr(null);
    // Checked here for a quick answer; the server enforces the same limits.
    const left = v.max_total_bytes - v.used_bytes;
    if (file.size > left) return setFileErr(`${file.name} is ${size(file.size)}, but only ${size(left)} of the ${v.max_total_mb} MB total is left. Remove a file or attach a smaller one.`);
    if (!/\.(pdf|jpe?g|png|webp|docx?|xlsx?|csv)$/i.test(file.name)) return setFileErr('Attach a PDF, image (JPG/PNG), Word or Excel file.');
    const fd = new FormData();
    fd.append('doc_type', docType);
    fd.append('file', file);
    setUploading(true);
    try {
      setV(await api.post<View>(`/supplier/${token}/files`, fd));
    } catch (e) {
      setFileErr((e as Error).message);
    } finally {
      setUploading(false);
    }
  };
  const remove = async (id: number) => {
    try { setV(await api.del<View>(`/supplier/${token}/files/${id}`)); } catch (e) { setFileErr((e as Error).message); }
  };

  useEffect(() => {
    document.title = 'Shipment notification — Fabtech Engineering';
    api.get<View>(`/supplier/${token}`).then((r) => {
      setV(r);
      if (r.bl_awb) setF({ ship_date: r.ship_date ?? '', bl_awb: r.bl_awb, etd: r.etd ?? '', eta: r.eta ?? '', mode: r.mode || 'Sea', vessel: r.vessel, supplier_note: r.supplier_note });
    }).catch((e) => setErr(e.message));
  }, [token]);

  const submit = async () => {
    setBusy(true);
    setFormErr(null);
    try {
      setV(await api.post<View>(`/supplier/${token}`, f));
    } catch (e) {
      setFormErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const open = v && !v.expired && (v.status === 'Awaiting Supplier' || v.status === 'Correction Requested');
  return (
    <div className="sp-wrap">
      <div className="sp-card">
        <div className="sp-head">
          <img src={logo} alt="Fabtech Engineering LLC logo" />
          <div><div style={{ fontWeight: 700 }}>Fabtech Engineering LLC</div><div className="small muted">Supplier shipment notification</div></div>
        </div>
        {err && <Alert tone="d" icon="ti-alert-triangle">{err}</Alert>}
        {!v && !err && <Loading />}
        {v && (
          <>
            <div className="dg">
              <div className="df"><div className="dl">Purchase order</div><div className="dv">{v.po_number}</div></div>
              <div className="df"><div className="dl">Shipment</div><div className="dv">{v.consignment_seq ? `Consignment ${v.consignment_seq} of ${v.consignment_total}` : 'Full order'} · {v.incoterms}</div></div>
            </div>
            {v.status === 'Correction Requested' && <Alert tone="w" icon="ti-message-exclamation"><strong>Please correct and resubmit:</strong> {v.review_note}</Alert>}
            {v.status === 'Submitted' && <Alert tone="s" icon="ti-circle-check">Thank you. Your details were submitted on {fmtDate(v.submitted_at)} and are being reviewed by our logistics team.</Alert>}
            {v.status === 'Confirmed' && <Alert tone="s" icon="ti-circle-check">Thank you. Our logistics team has confirmed these shipment details.</Alert>}
            {v.expired && v.status !== 'Confirmed' && v.status !== 'Submitted' && <Alert tone="d" icon="ti-clock">This link expired on {fmtDate(v.expires_at)}. Please ask Fabtech Engineering logistics for a new one.</Alert>}
            {open ? (
              <>
                <p className="small muted">Enter the shipping details for this shipment. Fabtech's Logistics Officer is notified as soon as you submit.</p>
                <div className="fg2">
                  <Field label="Shipping date"><input className="fi" type="date" value={f.ship_date} onChange={(e) => setF({ ...f, ship_date: e.target.value })} /></Field>
                  <Field label="Mode"><select className="fi" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option>Sea</option><option>Air</option><option>Road</option></select></Field>
                  <Field label={f.mode === 'Air' ? 'AWB number' : 'BL number'}><input className="fi" value={f.bl_awb} onChange={(e) => setF({ ...f, bl_awb: e.target.value })} /></Field>
                  <Field label={f.mode === 'Air' ? 'Flight' : f.mode === 'Road' ? 'Truck / carrier' : 'Vessel / voyage'}><input className="fi" value={f.vessel} onChange={(e) => setF({ ...f, vessel: e.target.value })} /></Field>
                  <Field label="ETD (departure)"><input className="fi" type="date" value={f.etd} onChange={(e) => setF({ ...f, etd: e.target.value })} /></Field>
                  <Field label="ETA (arrival)"><input className="fi" type="date" value={f.eta} onChange={(e) => setF({ ...f, eta: e.target.value })} /></Field>
                </div>
                <div className="section-title" style={{ marginTop: 14 }}><i className="ti ti-paperclip" /> Attachments (optional)</div>
                <p className="small muted" style={{ marginTop: -4 }}>BL/AWB copy, commercial invoice, packing list and so on. PDF, JPG/PNG, Word or Excel, up to {v.max_total_mb} MB for all files together.</p>
                <div className="row small muted" style={{ marginBottom: 8 }}>
                  <div style={{ flex: 1 }}><Progress value={Math.min(100, Math.round((v.used_bytes / v.max_total_bytes) * 100))} /></div>
                  <span><strong>{size(v.used_bytes)}</strong> of {v.max_total_mb} MB used</span>
                </div>
                {v.files.map((f) => (
                  <div className="row sp-file" key={f.id}>
                    <i className="ti ti-file-text" /><div style={{ flex: 1 }}><strong>{f.original_name}</strong> <span className="small muted">· {f.doc_type} · {size(f.size_bytes)}</span></div>
                    <button className="btn btn-sm" onClick={() => remove(f.id)} title="Remove file"><i className="ti ti-x" />Remove</button>
                  </div>
                ))}
                {v.used_bytes < v.max_total_bytes && (
                  <div className="row" style={{ marginTop: 6 }}>
                    <select className="fi" style={{ width: 220 }} value={docType} onChange={(e) => setDocType(e.target.value)}>{v.doc_types.map((d) => <option key={d}>{d}</option>)}</select>
                    <label className={`btn btn-sm ${uploading ? 'disabled' : ''}`} style={{ cursor: 'pointer' }}>
                      <i className="ti ti-upload" />{uploading ? 'Uploading…' : 'Choose file'}
                      <input type="file" accept={ACCEPT} hidden disabled={uploading} onChange={(e) => attach(e.target)} />
                    </label>
                  </div>
                )}
                {fileErr && <div style={{ marginTop: 8 }}><Alert tone="d" icon="ti-alert-triangle">{fileErr}</Alert></div>}
                <div style={{ marginTop: 10 }}><Field label="Note (optional)"><textarea className="fi" rows={2} value={f.supplier_note} onChange={(e) => setF({ ...f, supplier_note: e.target.value })} /></Field></div>
                {formErr && <div style={{ marginTop: 10 }}><Alert tone="d" icon="ti-alert-triangle">{formErr}</Alert></div>}
                <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
                  <button className="btn btn-p" disabled={busy} onClick={submit}><i className="ti ti-send" />Submit shipment details</button>
                </div>
              </>
            ) : v.bl_awb && (
              <div className="dg">
                {([['Shipping date', fmtDate(v.ship_date)], ['BL / AWB', v.bl_awb], ['Vessel / flight', v.vessel], ['Mode', v.mode], ['ETD', fmtDate(v.etd)], ['ETA', fmtDate(v.eta)]] as const).map(([l, x]) => (
                  <div className="df" key={l}><div className="dl">{l}</div><div className="dv">{x}</div></div>
                ))}
                {v.files.length > 0 && <div className="df" style={{ gridColumn: '1 / -1' }}><div className="dl">Attachments</div><div className="dv">{v.files.map((f) => `${f.original_name} (${f.doc_type})`).join(', ')}</div></div>}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
