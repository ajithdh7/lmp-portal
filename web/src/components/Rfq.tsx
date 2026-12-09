import { useEffect, useMemo, useState } from 'react';
import { api, fileUrl } from '../api';
import type { Forwarder, FollowupTarget, PO, Rfq, RfqRecipient } from '../types';
import { Alert, Badge, Field, fmtDate, Loading, Modal, useAction, useApi, useToast } from './ui';

const tName = (t: { seq: number | null }, base = 'pos') => (t.seq ? `Consignment ${t.seq}` : base === 'sos' ? 'Whole SO' : 'Whole PO');
/** The same RFQ screens serve POs (import, base 'pos') and SOs (export, base 'sos'). For an SO, pass po_number = so_number. */
type Base = 'pos' | 'sos';
const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.csv';

/** Step 1: choose the forwarders, cargo details and packing list. */
export function RfqModal({ po, target, onClose, onSaved, base = 'pos' }: { po: PO; target: Pick<FollowupTarget, 'consignment_id' | 'seq'>; onClose: () => void; onSaved: (po: PO) => void; base?: Base }) {
  const exp = base === 'sos';
  const { data: ffs } = useApi<Forwarder[]>('/settings/forwarders');
  const active = (ffs ?? []).filter((f) => f.active);
  const cons = po.consignments?.find((c) => c.id === target.consignment_id);
  const existingPL = (po.documents ?? []).filter((d) => d.doc_type === 'Packing List');
  const [sel, setSel] = useState<number[]>([]);
  const [f, setF] = useState({ mode: 'Sea', origin: exp ? 'Fabtech, Sharjah (via Jebel Ali)' : '', destination: exp ? ((po as any).destination ?? '') : 'Jebel Ali, Dubai', cargo_ready_date: '', quote_due: '', cargo_details: cons?.weight ? `Weight ${cons.weight}` : '' });
  const [plDoc, setPlDoc] = useState<number | ''>(existingPL[0]?.id ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const { busy, run } = useAction();
  const toggle = (id: number) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);

  const save = async () => {
    const fd = new FormData();
    fd.append('forwarder_ids', sel.join(','));
    fd.append('consignment_id', target.consignment_id ? String(target.consignment_id) : '');
    for (const [k, v] of Object.entries(f)) fd.append(k, v);
    if (file) fd.append('packing_list', file);
    else if (plDoc) fd.append('packing_list_doc_id', String(plDoc));
    const r = await run(() => api.post<PO>(`/${base}/${po.id}/rfqs`, fd), `✓ Quote request created for ${sel.length} forwarder${sel.length === 1 ? '' : 's'}`);
    if (r) onSaved(r);
  };
  const pick = (input: HTMLInputElement) => {
    const x = input.files?.[0];
    setFileErr(null);
    if (!x) return;
    if (x.size > 10 * 1024 * 1024) { input.value = ''; setFile(null); return setFileErr(`${x.name} is larger than 10 MB.`); }
    setFile(x);
  };

  return (
    <Modal wide title={`Request freight quotes — ${po.po_number} · ${tName(target, base)}`} onClose={onClose}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <label className="fl" style={{ margin: 0 }}>Freight forwarders ({sel.length} selected)</label>
        {active.length > 0 && <span className="small link" style={{ cursor: 'pointer' }} onClick={() => setSel(sel.length === active.length ? [] : active.map((x) => x.id))}>{sel.length === active.length ? 'Clear all' : 'Select all'}</span>}
      </div>
      {!ffs ? <Loading /> : active.length === 0 ? <Alert tone="w" icon="ti-alert-triangle">No approved forwarders yet. An Admin can add them in Settings → Freight forwarders.</Alert> : (
        <div className="ff-pick">
          {active.map((x) => (
            <label key={x.id} className={`ff-opt ${sel.includes(x.id) ? 'on' : ''}`}>
              <input type="checkbox" checked={sel.includes(x.id)} onChange={() => toggle(x.id)} />
              <div style={{ flex: 1 }}><strong>{x.name}</strong><div className="small muted">{x.modes} · {x.email || <span style={{ color: 'var(--danger)' }}>no email in registry</span>}</div></div>
            </label>
          ))}
        </div>
      )}
      <div className="fg2" style={{ marginTop: 12 }}>
        <Field label="Mode"><select className="fi" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option>Sea</option><option>Air</option><option>Road</option></select></Field>
        <Field label="Quotes due by"><input className="fi" type="date" value={f.quote_due} onChange={(e) => setF({ ...f, quote_due: e.target.value })} /></Field>
        <Field label="Origin (collection / port)"><input className="fi" value={f.origin} placeholder={po.incoterms === 'EXW' ? "Supplier's premises" : 'e.g. Hamburg port'} onChange={(e) => setF({ ...f, origin: e.target.value })} /></Field>
        <Field label="Destination"><input className="fi" value={f.destination} onChange={(e) => setF({ ...f, destination: e.target.value })} /></Field>
        <Field label="Cargo ready date"><input className="fi" type="date" value={f.cargo_ready_date} onChange={(e) => setF({ ...f, cargo_ready_date: e.target.value })} /></Field>
        <Field label="Cargo details"><input className="fi" value={f.cargo_details} placeholder="Packages, weight, dimensions" onChange={(e) => setF({ ...f, cargo_details: e.target.value })} /></Field>
      </div>
      <div style={{ marginTop: 12 }}>
        <label className="fl">Packing list (attached to every email)</label>
        {existingPL.length > 0 && !file && (
          <select className="fi" style={{ marginBottom: 6 }} value={plDoc} onChange={(e) => setPlDoc(e.target.value ? Number(e.target.value) : '')}>
            {existingPL.map((d) => <option key={d.id} value={d.id}>Use PO document: {d.original_name}</option>)}
            <option value="">No packing list</option>
          </select>
        )}
        <div className="row">
          <label className="btn btn-sm" style={{ cursor: 'pointer' }}><i className="ti ti-paperclip" />{file ? 'Change file' : existingPL.length ? 'Upload a different one' : 'Attach packing list'}
            <input type="file" accept={ACCEPT} hidden onChange={(e) => pick(e.target)} /></label>
          {file && <span className="small"><strong>{file.name}</strong> · {file.size < 1024 * 1024 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1024 / 1024).toFixed(1)} MB`} <span className="link" style={{ cursor: 'pointer' }} onClick={() => setFile(null)}>remove</span></span>}
          {!file && !existingPL.length && <span className="small muted">PDF, Excel, Word or image, up to 10 MB. It is also saved to the PO documents.</span>}
        </div>
        {fileErr && <div style={{ marginTop: 6 }}><Alert tone="d" icon="ti-alert-triangle">{fileErr}</Alert></div>}
      </div>
      <div className="actions">
        <button className="btn btn-sm" onClick={onClose}>Cancel</button>
        <button className="btn btn-p btn-sm" disabled={busy || sel.length === 0} onClick={save}>Create and continue to send ({sel.length})</button>
      </div>
    </Modal>
  );
}

interface Preview { recipients: { id: number; name: string; email: string }[]; cc: string; subject: string; body: string; attachment: string | null; attachment_file_id: number | null; can_send: boolean }

/** Step 2: send to all selected forwarders at once. */
export function RfqSendModal({ po, rfq, onClose, onSaved, base = 'pos' }: { po: PO; rfq: Rfq; onClose: () => void; onSaved: (po: PO) => void; base?: Base }) {
  const [p, setP] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { busy, run } = useAction();
  const toast = useToast();
  useEffect(() => { api.get<Preview>(`/${base}/${po.id}/rfqs/${rfq.id}/message`).then(setP).catch((e) => setErr(e.message)); }, [base, po.id, rfq.id]);
  const withEmail = p?.recipients.filter((r) => r.email) ?? [];
  const noEmail = p?.recipients.filter((r) => !r.email) ?? [];

  const outlook = async () => {
    if (!p) return;
    const q = new URLSearchParams({ bcc: withEmail.map((r) => r.email).join(','), subject: p.subject, body: p.body.replace(/^Dear .*,/, 'Dear Sir / Madam,') }).toString().replace(/\+/g, '%20');
    window.location.href = `mailto:${encodeURIComponent(p.cc)}?${q}`;
    const r = await run(() => api.post<{ po: PO }>(`/${base}/${po.id}/rfqs/${rfq.id}/send`, { method: 'outlook' }), 'Opened in your mail app with all forwarders in Bcc. Attach the packing list there before sending.');
    if (r) { onSaved(r.po); onClose(); }
  };
  const send = async () => {
    const r = await run(() => api.post<{ po: PO; summary: { sent: string[]; failed: string[]; no_email: string[] } }>(`/${base}/${po.id}/rfqs/${rfq.id}/send`, { method: 'lmp_email' }));
    if (!r) return;
    onSaved(r.po);
    const s = r.summary;
    toast(`✓ Sent to ${s.sent.length} forwarder${s.sent.length === 1 ? '' : 's'}${s.failed.length ? `; failed: ${s.failed.join(', ')}` : ''}${s.no_email.length ? `; no email: ${s.no_email.join(', ')}` : ''}`, s.failed.length > 0);
    onClose();
  };

  return (
    <Modal wide title={`Send quote request to ${rfq.recipients.length} forwarder${rfq.recipients.length === 1 ? '' : 's'}`} onClose={onClose}>
      {!p ? <Loading error={err} /> : (
        <>
          <label className="fl">Recipients (each gets a separate email)</label>
          <div className="row" style={{ marginBottom: 8 }}>
            {p.recipients.map((r) => <Badge key={r.id} c={r.email ? 'ba' : 'bd'} icon={r.email ? 'ti-mail' : 'ti-mail-off'}>{r.name}{r.email ? ` · ${r.email}` : ' · no email'}</Badge>)}
          </div>
          {noEmail.length > 0 && <Alert tone="w" icon="ti-alert-triangle">{noEmail.map((r) => r.name).join(', ')} {noEmail.length === 1 ? 'has' : 'have'} no email in the registry and will be skipped. Add it in Settings → Freight forwarders.</Alert>}
          <div className="fg2">
            <Field label="Cc (you, replies come to you)"><input className="fi" readOnly value={p.cc} /></Field>
            <Field label="Attachment">{p.attachment
              ? <a className="fi" style={{ display: 'block' }} href={fileUrl(p.attachment_file_id!)} target="_blank" rel="noreferrer"><i className="ti ti-paperclip" /> {p.attachment}</a>
              : <input className="fi" readOnly value="No packing list attached" />}</Field>
          </div>
          <div style={{ marginTop: 10 }}><Field label="Subject"><input className="fi" readOnly value={p.subject} /></Field></div>
          <div style={{ marginTop: 10 }}><Field label={`Message (shown for ${p.recipients[0]?.name})`}><pre className="msg-body">{p.body}</pre></Field></div>
          <div style={{ marginTop: 10 }}>
            {p.can_send
              ? <Alert tone="s" icon="ti-send">Send from LMP emails each forwarder separately with the packing list attached, and logs every email on the PO.</Alert>
              : <Alert tone="a" icon="ti-info-circle">LMP email isn't set up yet. <strong>Open in Outlook</strong> opens one email with all forwarders in Bcc, so they don't see each other. {p.attachment ? <>Attach the packing list in Outlook before sending (a mail link can't carry files); download it from the Attachment link above.</> : 'You can attach a packing list in Outlook before sending.'}</Alert>}
          </div>
          <div className="actions">
            <button className="btn btn-sm" onClick={onClose}>Later</button>
            <button className="btn btn-sm" disabled={busy || withEmail.length === 0} onClick={outlook}><i className="ti ti-mail" />Open in Outlook</button>
            <button className="btn btn-p btn-sm" disabled={busy || !p.can_send || withEmail.length === 0} title={p.can_send ? '' : 'Email sending is not set up yet'} onClick={send}><i className="ti ti-send" />Send to {withEmail.length} from LMP</button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Step 3: record each forwarder's quote, compare, and award. */
export function QuotesModal({ po, rfq, onClose, onSaved, onAwarded, base = 'pos' }: { po: PO; rfq: Rfq; onClose: () => void; onSaved: (po: PO) => void; onAwarded: (po: PO) => void; base?: Base }) {
  const [edit, setEdit] = useState<Record<number, Partial<RfqRecipient>>>({});
  const { busy, run } = useAction();
  const val = (x: RfqRecipient) => ({ ...x, ...edit[x.id] });
  const lowest = useMemo(() => {
    const byCur: Record<string, number> = {};
    for (const x of rfq.recipients) if (x.quote_amount !== null) byCur[x.quote_currency] = Math.min(byCur[x.quote_currency] ?? Infinity, x.quote_amount);
    return byCur;
  }, [rfq]);
  const set = (id: number, k: keyof RfqRecipient, v: unknown) => setEdit({ ...edit, [id]: { ...edit[id], [k]: v } });
  const save = async (x: RfqRecipient) => {
    const v = val(x);
    const r = await run(() => api.put<PO>(`/${base}/${po.id}/rfqs/${rfq.id}/quotes/${x.id}`, {
      quote_amount: v.quote_amount === null || v.quote_amount === undefined ? 0 : Number(v.quote_amount), quote_currency: v.quote_currency || 'AED',
      transit_days: v.transit_days === null || v.transit_days === undefined || (v.transit_days as unknown) === '' ? null : Number(v.transit_days),
      valid_until: v.valid_until || null, quote_notes: v.quote_notes ?? '',
    }), `✓ Quote saved for ${x.name}`);
    if (r) { const { [x.id]: _, ...rest } = edit; setEdit(rest); onSaved(r); }
  };
  const award = async (x: RfqRecipient) => {
    const r = await run(() => api.post<PO>(`/${base}/${po.id}/rfqs/${rfq.id}/award`, { recipient_id: x.id }), `✓ Awarded to ${x.name}. Booking request created`);
    if (r) onAwarded(r);
  };
  const quoted = rfq.recipients.filter((x) => x.quote_amount !== null).length;

  return (
    <Modal wide title={`Freight quotes — ${po.po_number}${rfq.consignment_seq ? ` · Consignment ${rfq.consignment_seq}` : ''}`} onClose={onClose}>
      <div className="small muted" style={{ marginBottom: 8 }}>{rfq.mode} · {rfq.origin} → {rfq.destination} · cargo ready {fmtDate(rfq.cargo_ready_date)}{rfq.quote_due && ` · quotes due ${fmtDate(rfq.quote_due)}`} · {quoted}/{rfq.recipients.length} quoted</div>
      <div className="card flush" style={{ marginBottom: 0 }}>
        <table className="qt">
          <thead><tr><th>Forwarder</th><th className="num">Amount</th><th>Cur.</th><th>Transit (days)</th><th>Valid until</th><th>Notes</th><th /></tr></thead>
          <tbody>
            {rfq.recipients.map((x) => {
              const v = val(x);
              const dirty = !!edit[x.id];
              const isLow = x.quote_amount !== null && lowest[x.quote_currency] === x.quote_amount && quoted > 1;
              return (
                <tr key={x.id} className={isLow ? 'low' : ''}>
                  <td><strong>{x.name}</strong>{isLow && <> <Badge c="bs">Lowest {x.quote_currency}</Badge></>}<div className="small muted">{x.quoted_at ? `Quoted ${fmtDate(x.quoted_at)}` : 'Awaiting quote'}</div></td>
                  <td><input className="fi num" type="number" min={0} style={{ width: 100 }} value={v.quote_amount ?? ''} onChange={(e) => set(x.id, 'quote_amount', e.target.value === '' ? null : Number(e.target.value))} /></td>
                  <td><select className="fi" style={{ width: 72 }} value={v.quote_currency} onChange={(e) => set(x.id, 'quote_currency', e.target.value)}>{['AED', 'USD', 'EUR', 'GBP'].map((c) => <option key={c}>{c}</option>)}</select></td>
                  <td><input className="fi" type="number" min={0} style={{ width: 70 }} value={v.transit_days ?? ''} onChange={(e) => set(x.id, 'transit_days', e.target.value === '' ? null : Number(e.target.value))} /></td>
                  <td><input className="fi" type="date" style={{ width: 140 }} value={v.valid_until ?? ''} onChange={(e) => set(x.id, 'valid_until', e.target.value)} /></td>
                  <td><input className="fi" style={{ width: 150 }} value={v.quote_notes ?? ''} onChange={(e) => set(x.id, 'quote_notes', e.target.value)} /></td>
                  <td className="num"><div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                    <button className="btn btn-sm" disabled={busy || !dirty || v.quote_amount === null} onClick={() => save(x)}>Save</button>
                    <button className="btn btn-s btn-sm" disabled={busy || dirty || x.quote_amount === null} onClick={() => award(x)}><i className="ti ti-award" />Award</button>
                  </div></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>Award closes the quote request and creates a booking request with that forwarder, carrying the cargo details and the quoted price. You then send it and log the confirmation as usual.</p>
      <div className="actions"><button className="btn btn-sm" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
