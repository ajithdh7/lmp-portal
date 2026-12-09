import { useEffect, useState } from 'react';
import { api } from '../api';
import logo from '../assets/logo.png';
import { Alert, Field, fmtDate, Loading, Progress } from '../components/ui';

interface View {
  so_number: string; customer: string; incoterms: string; destination: string; consignment_seq: number | null; consignment_total: number;
  collection: boolean; rule_label: string; status: string; expired: boolean; expires_at: string; review_note: string;
  forwarder_name: string; forwarder_contact: string; booking_ref: string; mode: string; vessel: string;
  collection_date: string | null; cutoff_date: string | null; etd: string | null; eta: string | null; customer_note: string; submitted_at: string | null;
  files: { id: number; doc_type: string; original_name: string; size_bytes: number }[]; max_total_mb: number; max_total_bytes: number; used_bytes: number; doc_types: string[];
}

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.csv';
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : b === 0 ? '0 KB' : `${Math.max(1, Math.round(b / 1024))} KB`);
const blank = { forwarder_name: '', forwarder_contact: '', booking_ref: '', mode: 'Sea', vessel: '', collection_date: '', cutoff_date: '', etd: '', eta: '', customer_note: '' };

/** Export, buyer-arranged freight (EXW/FCA/FAS/FOB): the customer gives their forwarder's booking or collection details through a private link. */
export function CustomerPortal({ token }: { token: string }) {
  const [v, setV] = useState<View | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [docType, setDocType] = useState('Booking Confirmation');
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    document.title = 'Booking details — Fabtech Engineering';
    api.get<View>(`/customer/${token}`).then((r) => {
      setV(r);
      if (r.forwarder_name) setF({ forwarder_name: r.forwarder_name, forwarder_contact: r.forwarder_contact, booking_ref: r.booking_ref, mode: r.mode || 'Sea', vessel: r.vessel,
        collection_date: r.collection_date ?? '', cutoff_date: r.cutoff_date ?? '', etd: r.etd ?? '', eta: r.eta ?? '', customer_note: r.customer_note });
    }).catch((e) => setErr(e.message));
  }, [token]);

  const attach = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file || !v) return;
    setFileErr(null);
    const left = v.max_total_bytes - v.used_bytes;
    if (file.size > left) return setFileErr(`${file.name} is ${size(file.size)}, but only ${size(left)} of the ${v.max_total_mb} MB total is left. Remove a file or attach a smaller one.`);
    if (!/\.(pdf|jpe?g|png|webp|docx?|xlsx?|csv)$/i.test(file.name)) return setFileErr('Attach a PDF, image (JPG/PNG), Word or Excel file.');
    const fd = new FormData();
    fd.append('doc_type', docType);
    fd.append('file', file);
    setUploading(true);
    try { setV(await api.post<View>(`/customer/${token}/files`, fd)); } catch (e) { setFileErr((e as Error).message); } finally { setUploading(false); }
  };
  const remove = async (id: number) => {
    try { setV(await api.del<View>(`/customer/${token}/files/${id}`)); } catch (e) { setFileErr((e as Error).message); }
  };
  const submit = async () => {
    setBusy(true); setFormErr(null);
    try { setV(await api.post<View>(`/customer/${token}`, f)); } catch (e) { setFormErr((e as Error).message); } finally { setBusy(false); }
  };

  const open = v && !v.expired && (v.status === 'Awaiting Customer' || v.status === 'Correction Requested');
  const c = v?.collection;
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="sp-wrap">
      <div className="sp-card">
        <div className="sp-head">
          <img src={logo} alt="Fabtech Engineering LLC logo" />
          <div><div style={{ fontWeight: 700 }}>Fabtech Engineering LLC</div><div className="small muted">{c ? 'Collection details' : 'Your forwarder’s booking details'}</div></div>
        </div>
        {err && <Alert tone="d" icon="ti-alert-triangle">{err}</Alert>}
        {!v && !err && <Loading />}
        {v && (
          <>
            <div className="dg">
              <div className="df"><div className="dl">Our sales order</div><div className="dv">{v.so_number}</div></div>
              <div className="df"><div className="dl">Shipment</div><div className="dv">{v.consignment_seq ? `Consignment ${v.consignment_seq} of ${v.consignment_total}` : 'Full order'} · {v.incoterms}</div></div>
              <div className="df"><div className="dl">Customer</div><div className="dv">{v.customer}</div></div>
              <div className="df"><div className="dl">Destination</div><div className="dv">{v.destination || '—'}</div></div>
            </div>
            {v.status === 'Correction Requested' && <Alert tone="w" icon="ti-message-exclamation"><strong>Please correct and resubmit:</strong> {v.review_note}</Alert>}
            {v.status === 'Submitted' && <Alert tone="s" icon="ti-circle-check">Thank you. Your details were submitted on {fmtDate(v.submitted_at)} and are being reviewed by our logistics team.</Alert>}
            {v.status === 'Confirmed' && <Alert tone="s" icon="ti-circle-check">Thank you. Our logistics team has confirmed these details and will have the goods ready.</Alert>}
            {v.expired && v.status !== 'Confirmed' && v.status !== 'Submitted' && <Alert tone="d" icon="ti-clock">This link expired on {fmtDate(v.expires_at)}. Please ask Fabtech Engineering logistics for a new one.</Alert>}
            {open ? (
              <>
                <p className="small muted">{c
                  ? `This order is sold ${v.rule_label}: you collect from our premises in Sharjah. Tell us when and who will collect, so the goods and export documents are ready.`
                  : `This order is sold ${v.rule_label}: your forwarder books the main freight. Send us their booking so we deliver the goods, cleared for export, before the cargo cut-off.`}</p>
                <div className="fg2">
                  <Field label={c ? 'Collecting forwarder / transporter' : 'Your freight forwarder'}><input className="fi" value={f.forwarder_name} onChange={set('forwarder_name')} /></Field>
                  <Field label="Contact (name, phone or email)"><input className="fi" value={f.forwarder_contact} onChange={set('forwarder_contact')} /></Field>
                  <Field label="Mode"><select className="fi" value={f.mode} onChange={set('mode')}><option>Sea</option><option>Air</option><option>Road</option></select></Field>
                  <Field label={c ? 'Booking reference (optional)' : 'Booking reference'}><input className="fi" value={f.booking_ref} onChange={set('booking_ref')} /></Field>
                  {c && <Field label="Collection date"><input className="fi" type="date" value={f.collection_date} onChange={set('collection_date')} /></Field>}
                  {!c && <Field label={f.mode === 'Air' ? 'Flight' : f.mode === 'Road' ? 'Truck / carrier' : 'Vessel / voyage'}><input className="fi" value={f.vessel} onChange={set('vessel')} /></Field>}
                  {!c && <Field label="Cargo cut-off (latest delivery to port / terminal)"><input className="fi" type="date" value={f.cutoff_date} onChange={set('cutoff_date')} /></Field>}
                  <Field label={c ? 'ETD (optional)' : 'ETD (departure)'}><input className="fi" type="date" value={f.etd} onChange={set('etd')} /></Field>
                  {!c && <Field label="ETA (optional)"><input className="fi" type="date" value={f.eta} onChange={set('eta')} /></Field>}
                </div>
                <div className="section-title" style={{ marginTop: 14 }}><i className="ti ti-paperclip" /> Attachments (optional)</div>
                <p className="small muted" style={{ marginTop: -4 }}>Booking confirmation, shipping instructions, collection order. PDF, JPG/PNG, Word or Excel, up to {v.max_total_mb} MB for all files together.</p>
                <div className="row small muted" style={{ marginBottom: 8 }}>
                  <div style={{ flex: 1 }}><Progress value={Math.min(100, Math.round((v.used_bytes / v.max_total_bytes) * 100))} /></div>
                  <span><strong>{size(v.used_bytes)}</strong> of {v.max_total_mb} MB used</span>
                </div>
                {v.files.map((x) => (
                  <div className="row sp-file" key={x.id}>
                    <i className="ti ti-file-text" /><div style={{ flex: 1 }}><strong>{x.original_name}</strong> <span className="small muted">· {x.doc_type} · {size(x.size_bytes)}</span></div>
                    <button className="btn btn-sm" onClick={() => remove(x.id)} title="Remove file"><i className="ti ti-x" />Remove</button>
                  </div>
                ))}
                {v.used_bytes < v.max_total_bytes && (
                  <div className="row" style={{ marginTop: 6 }}>
                    <select className="fi" style={{ width: 240 }} value={docType} onChange={(e) => setDocType(e.target.value)}>{v.doc_types.map((d) => <option key={d}>{d}</option>)}</select>
                    <label className={`btn btn-sm ${uploading ? 'disabled' : ''}`} style={{ cursor: 'pointer' }}>
                      <i className="ti ti-upload" />{uploading ? 'Uploading…' : 'Choose file'}
                      <input type="file" accept={ACCEPT} hidden disabled={uploading} onChange={(e) => attach(e.target)} />
                    </label>
                  </div>
                )}
                {fileErr && <div style={{ marginTop: 8 }}><Alert tone="d" icon="ti-alert-triangle">{fileErr}</Alert></div>}
                <div style={{ marginTop: 10 }}><Field label="Note (optional)"><textarea className="fi" rows={2} value={f.customer_note} onChange={set('customer_note')} /></Field></div>
                {formErr && <div style={{ marginTop: 10 }}><Alert tone="d" icon="ti-alert-triangle">{formErr}</Alert></div>}
                <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
                  <button className="btn btn-p" disabled={busy} onClick={submit}><i className="ti ti-send" />Submit {c ? 'collection' : 'booking'} details</button>
                </div>
              </>
            ) : v.forwarder_name && (
              <div className="dg">
                {([[c ? 'Collected by' : 'Forwarder', v.forwarder_name], ['Booking ref', v.booking_ref || '—'], ['Mode', v.mode], c ? ['Collection date', fmtDate(v.collection_date)] : ['Vessel / flight', v.vessel],
                  ['Cut-off', fmtDate(v.cutoff_date)], ['ETD', fmtDate(v.etd)]] as const).map(([l, x]) => (
                  <div className="df" key={l}><div className="dl">{l}</div><div className="dv">{x}</div></div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
