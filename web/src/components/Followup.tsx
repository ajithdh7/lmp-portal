import { useState } from 'react';
import { api, fileUrl } from '../api';
import { useAuth } from '../auth';
import type { Booking, Forwarder, FollowupTarget, PO, Rfq, SupplierNotice } from '../types';
import { QuotesModal, RfqModal, RfqSendModal } from './Rfq';
import { CommunicationLog, SendMessageModal, SentStatus } from './SendMessage';
import { Alert, Badge, Field, fmtDate, Modal, useAction, useApi, useToast } from './ui';

const supplierUrl = (token: string) => `${window.location.origin}/supplier/${token}`;
const targetName = (t: { seq: number | null }) => (t.seq ? `Consignment ${t.seq}` : 'Whole PO');

/** FR-IMP-003/004/005: Incoterm responsibility and the Logistics Officer's follow-up for each shipment of the PO. */
export function ShipmentFollowup({ po, onChange }: { po: PO; onChange: (po: PO) => void }) {
  const { can } = useAuth();
  const editable = can('shipment:update');
  const fu = po.followup!;
  const rule = fu.rule;
  const { busy, run } = useAction();
  const [details, setDetails] = useState<{ incoterms: string; logistics_officer_id: number | null } | null>(null);
  const [booking, setBooking] = useState<FollowupTarget | null>(null);
  const [confirm, setConfirm] = useState<Booking | null>(null);
  const [link, setLink] = useState<FollowupTarget | null>(null);
  const [review, setReview] = useState<SupplierNotice | null>(null);
  const [rfqNew, setRfqNew] = useState<FollowupTarget | null>(null);
  const [rfqSend, setRfqSend] = useState<Rfq | null>(null);
  const [quotes, setQuotes] = useState<number | null>(null);
  const quotesRfq = quotes ? po.rfqs?.find((x) => x.id === quotes) ?? null : null;
  const [send, setSend] = useState<{ kind: 'bookings' | 'supplier-links'; refId: number; title: string } | null>(null);
  const sendBooking = (b: Booking) => setSend({ kind: 'bookings', refId: b.id, title: `Send booking request to ${b.forwarder_name}` });
  const sendLink = (n: SupplierNotice) => setSend({ kind: 'supplier-links', refId: n.id, title: `Email shipment notification link to ${po.vendor}` });
  const officers = useApi<{ id: number; name: string; role: string }[]>(editable ? '/settings/users/officers' : null);

  const act = async (fn: () => Promise<PO>, msg: string) => {
    const r = await run(fn, msg);
    if (r) onChange(r);
    return r;
  };
  const prefile = fu.targets.filter((t) => t.prefiling);

  return (
    <>
      <div className="section-title"><i className="ti ti-route" /> Shipment follow-up — Incoterm routing</div>
      {prefile.map((t) => (
        <Alert key={`pf-${t.consignment_id}`} tone="w" icon="ti-alarm">
          <strong>Customs pre-filing:</strong> {targetName(t)} arrives {t.days_to_eta === 0 ? 'today' : `in ${t.days_to_eta} day${t.days_to_eta === 1 ? '' : 's'}`} ({fmtDate(t.eta)}). Prepare the BOE pre-filing and documents now.
        </Alert>
      ))}
      <div className="card fu-rule">
        <div className="fu-grid">
          <div><div className="dl">Incoterm</div><div className="dv">{po.incoterms ? <Badge c="ba">{po.incoterms}</Badge> : <Badge c="bd">Missing</Badge>} <span className="small muted">{rule?.label}</span></div></div>
          <div><div className="dl">Freight</div><div className="dv">{rule?.freight ?? '—'}</div></div>
          <div><div className="dl">Insurance</div><div className="dv">{po.incoterms === 'CFR' ? 'Buyer (Company)' : po.incoterms === 'CIF' ? 'Seller (Supplier)' : rule?.insurance ?? '—'}</div></div>
          <div><div className="dl">Logistics Officer</div><div className="dv">{po.logistics_officer_name ?? <span className="muted">Not assigned (all LOs notified)</span>}</div></div>
        </div>
        <div className="fu-action">
          <i className={`ti ${rule?.workflow === 'booking' ? 'ti-truck-delivery' : rule ? 'ti-mail-forward' : 'ti-alert-triangle'}`} />
          <div style={{ flex: 1 }}>
            <strong>{rule ? rule.action : 'No Incoterm on this PO, so the follow-up cannot be routed.'}</strong>
            <div className="small muted">{rule ? `Triggered by: ${rule.trigger}. ${rule.workflow === 'booking' ? 'Book an approved freight forwarder for each shipment.' : 'Send the supplier a shipment notification link for each shipment.'}` : 'Set the Incoterm (it normally comes from SAP B1).'}</div>
          </div>
          {editable && <button className="btn btn-sm" onClick={() => setDetails({ incoterms: po.incoterms, logistics_officer_id: po.logistics_officer_id })}><i className="ti ti-pencil" />Incoterm / LO</button>}
        </div>
      </div>

      <div className="card flush" style={{ marginBottom: 14 }}>
        <table>
          <thead><tr><th>Shipment</th><th>Follow-up status</th><th>{fu.workflow === 'booking' ? 'Freight booking' : 'Supplier notification'}</th><th>ETD → ETA</th><th className="num">Action</th></tr></thead>
          <tbody>
            {fu.targets.length === 0 && <tr><td colSpan={5} className="empty">Add a consignment to start follow-up.</td></tr>}
            {fu.targets.map((t) => {
              const b = t.booking ? po.bookings?.find((x) => x.id === t.booking!.id) ?? t.booking : null;
              // The full notice (with its files) comes from the PO's notice list.
              const n = t.notice ? po.supplier_notices?.find((x) => x.id === t.notice!.id) ?? t.notice : null;
              const cons = po.consignments?.find((c) => c.id === t.consignment_id);
              const rq = !b ? po.rfqs?.find((x) => x.status === 'Open' && (x.consignment_id ?? null) === (t.consignment_id ?? null)) ?? null : null;
              const rqQuoted = rq ? rq.recipients.filter((x) => x.quote_amount !== null).length : 0;
              const etd = cons ? cons.etd : po.etd;
              return (
                <tr key={t.consignment_id ?? 0}>
                  <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{targetName(t)}</td>
                  <td><Badge c={t.tone}>{t.label}</Badge>{t.prefiling && <> <Badge c="bw" icon="ti-alarm">Pre-file</Badge></>}</td>
                  <td className="small">
                    {fu.workflow === 'booking' && b && (
                      <>
                        <div><strong>{b.forwarder_name}</strong> · {b.mode} · {b.origin} → {b.destination}</div>
                        <div className="muted">{b.status === 'Confirmed' ? `Ref ${b.booking_ref} · ${b.vessel}` : `Requested ${fmtDate(b.requested_at)} · cargo ready ${fmtDate(b.cargo_ready_date)}`}</div>
                        {b.status === 'Requested' && <SentStatus m={b.last_message} />}
                      </>
                    )}
                    {fu.workflow === 'supplier' && n && (
                      <>
                        {n.status === 'Submitted' || n.status === 'Confirmed'
                          ? <><div><strong>BL/AWB {n.bl_awb}</strong> · {n.mode} · {n.vessel}</div><div className="muted">Shipped {fmtDate(n.ship_date)} · submitted {fmtDate(n.submitted_at)}{n.files?.length ? ` · ${n.files.length} file${n.files.length === 1 ? '' : 's'}` : ''}</div></>
                          : <><div>{n.supplier_email || 'Link created'} · expires {fmtDate(n.expires_at)}</div>{n.status === 'Correction Requested' && <div className="muted">Asked: “{n.review_note}”</div>}<SentStatus m={n.last_message} /></>}
                      </>
                    )}
                    {fu.workflow === 'booking' && rq && (
                      <>
                        <div><strong>Quote request to {rq.recipients.length} forwarder{rq.recipients.length === 1 ? '' : 's'}</strong> · {rq.mode} · {rq.origin} → {rq.destination}</div>
                        <div className="muted">{rqQuoted}/{rq.recipients.length} quoted{rq.quote_due && ` · due ${fmtDate(rq.quote_due)}`}{rq.packing_name && <> · <i className="ti ti-paperclip" />{rq.packing_name}</>}</div>
                        {rq.last_message ? <SentStatus m={rq.last_message} /> : <div style={{ color: 'var(--warning)' }}>Not sent yet</div>}
                      </>
                    )}
                    {!b && !n && !rq && <span className="muted">—</span>}
                  </td>
                  <td className="small">{fmtDate(etd)} → {fmtDate(t.eta)}</td>
                  <td className="num">
                    {editable && t.state !== 'arrived' && rule && (
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        {fu.workflow === 'booking' && !b && !rq && <button className="btn btn-p btn-sm" onClick={() => setRfqNew(t)}><i className="ti ti-file-dollar" />Request quotes</button>}
                        {fu.workflow === 'booking' && !b && !rq && <button className="btn btn-sm" onClick={() => setBooking(t)}><i className="ti ti-truck-delivery" />Book directly</button>}
                        {rq && <button className={`btn btn-sm ${rq.last_message ? '' : 'btn-p'}`} onClick={() => setRfqSend(rq)}><i className="ti ti-send" />{rq.last_message ? 'Send again' : 'Send RFQ'}</button>}
                        {rq && <button className={`btn btn-sm ${rq.last_message && rqQuoted === rq.recipients.length ? 'btn-p' : ''}`} onClick={() => setQuotes(rq.id)}><i className="ti ti-scale" />Quotes ({rqQuoted}/{rq.recipients.length})</button>}
                        {rq && <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post<PO>(`/pos/${po.id}/rfqs/${rq.id}/cancel`), 'Quote request cancelled')}>Cancel</button>}
                        {fu.workflow === 'booking' && b?.status === 'Requested' && <button className={`btn btn-sm ${b.last_message ? '' : 'btn-p'}`} onClick={() => sendBooking(b)}><i className="ti ti-send" />{b.last_message ? 'Send again' : 'Send to forwarder'}</button>}
                        {fu.workflow === 'booking' && b?.status === 'Requested' && <button className="btn btn-s btn-sm" onClick={() => setConfirm(b)}><i className="ti ti-check" />Log confirmation</button>}
                        {fu.workflow === 'booking' && b && <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post<PO>(`/pos/${po.id}/bookings/${b.id}/cancel`), 'Booking cancelled')}>Cancel</button>}
                        {fu.workflow === 'supplier' && !n && (
                          <button className="btn btn-p btn-sm" onClick={() => setLink(t)}><i className="ti ti-link" />Create supplier link</button>
                        )}
                        {fu.workflow === 'supplier' && n && (n.status === 'Awaiting Supplier' || n.status === 'Correction Requested') && <>
                          <button className={`btn btn-sm ${n.last_message ? '' : 'btn-p'}`} onClick={() => sendLink(n)}><i className="ti ti-send" />{n.last_message ? 'Email again' : 'Email supplier'}</button>
                          <CopyLink token={n.token} />
                        </>}
                        {fu.workflow === 'supplier' && n?.status === 'Submitted' && <button className="btn btn-p btn-sm" onClick={() => setReview(n)}><i className="ti ti-clipboard-check" />Review</button>}
                        {fu.workflow === 'supplier' && n && ['Awaiting Supplier', 'Correction Requested', 'Submitted'].includes(n.status) && (
                          <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post<PO>(`/pos/${po.id}/supplier-links/${n.id}/revoke`), 'Supplier link withdrawn')}>Revoke</button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <CommunicationLog messages={po.messages ?? []} />

      {details && (
        <Modal title="Incoterm and Logistics Officer" onClose={() => setDetails(null)}>
          <div className="fg2">
            <Field label="Incoterm">
              <select className="fi" value={details.incoterms} onChange={(e) => setDetails({ ...details, incoterms: e.target.value })}>
                <option value="">— not set —</option>
                {['EXW', 'FCA', 'FOB', 'CFR', 'CIF', 'DAP', 'DDP'].map((c) => <option key={c}>{c}</option>)}
                {details.incoterms && !['EXW', 'FCA', 'FOB', 'CFR', 'CIF', 'DAP', 'DDP'].includes(details.incoterms) && <option>{details.incoterms}</option>}
              </select>
            </Field>
            <Field label="Assigned Logistics Officer">
              <select className="fi" value={details.logistics_officer_id ?? ''} onChange={(e) => setDetails({ ...details, logistics_officer_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">— not assigned —</option>
                {(officers.data ?? []).filter((u) => u.role === 'logistics' || u.role === 'admin').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </Field>
          </div>
          <p className="small muted">The Incoterm normally comes from SAP B1. Change it here only if SAP had none or it was wrong.</p>
          <div className="actions">
            <button className="btn btn-sm" onClick={() => setDetails(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy} onClick={async () => (await act(() => api.patch<PO>(`/pos/${po.id}/details`, details), '✓ Saved')) && setDetails(null)}>Save</button>
          </div>
        </Modal>
      )}
      {booking && <BookingModal po={po} target={booking} onClose={() => setBooking(null)} onSaved={(r) => {
        onChange(r); setBooking(null);
        // Straight on to sending the request, so it is not forgotten.
        const nb = r.bookings?.find((x) => x.status === 'Requested' && x.consignment_id === booking.consignment_id);
        if (nb) sendBooking(nb);
      }} />}
      {rfqNew && <RfqModal po={po} target={rfqNew} onClose={() => setRfqNew(null)} onSaved={(r) => {
        onChange(r); setRfqNew(null);
        const nr = r.rfqs?.find((x) => x.status === 'Open' && (x.consignment_id ?? null) === (rfqNew.consignment_id ?? null));
        if (nr) setRfqSend(nr);
      }} />}
      {rfqSend && <RfqSendModal po={po} rfq={rfqSend} onClose={() => setRfqSend(null)} onSaved={onChange} />}
      {quotesRfq && <QuotesModal po={po} rfq={quotesRfq} onClose={() => setQuotes(null)} onSaved={onChange} onAwarded={(r) => {
        onChange(r); setQuotes(null);
        const nb = r.bookings?.find((x) => x.status === 'Requested' && (x.consignment_id ?? null) === (quotesRfq.consignment_id ?? null));
        if (nb) sendBooking(nb);
      }} />}
      {confirm && <ConfirmBookingModal po={po} booking={confirm} onClose={() => setConfirm(null)} onSaved={(r) => { onChange(r); setConfirm(null); }} />}
      {link && <LinkModal po={po} target={link} onClose={() => setLink(null)} onSaved={onChange} onEmail={(n) => { setLink(null); sendLink(n); }} />}
      {send && <SendMessageModal po={po} kind={send.kind} refId={send.refId} title={send.title} onClose={() => setSend(null)} onSaved={onChange} />}
      {review && <ReviewModal po={po} notice={review} onClose={() => setReview(null)} onSaved={(r) => { onChange(r); setReview(null); }} />}
    </>
  );
}

function CopyLink({ token }: { token: string }) {
  const toast = useToast();
  return (
    <button className="btn btn-sm" onClick={async () => { await navigator.clipboard?.writeText(supplierUrl(token)).catch(() => {}); toast('✓ Supplier link copied'); }}>
      <i className="ti ti-copy" />Copy link
    </button>
  );
}

function BookingModal({ po, target, onClose, onSaved }: { po: PO; target: FollowupTarget; onClose: () => void; onSaved: (po: PO) => void }) {
  const { data: ffs } = useApi<Forwarder[]>('/settings/forwarders');
  const cons = po.consignments?.find((c) => c.id === target.consignment_id);
  const [f, setF] = useState({ forwarder_id: 0, mode: 'Sea', origin: '', destination: 'Jebel Ali, Dubai', cargo_ready_date: '', cargo_details: cons?.weight ? `Weight ${cons.weight}` : '' });
  const { busy, run } = useAction();
  const active = (ffs ?? []).filter((x) => x.active);
  const save = async () => {
    const r = await run(() => api.post<PO>(`/pos/${po.id}/bookings`, {
      ...f, forwarder_id: f.forwarder_id || active[0]?.id, consignment_id: target.consignment_id, cargo_ready_date: f.cargo_ready_date || null,
    }), '✓ Booking request created');
    if (r) onSaved(r);
  };
  return (
    <Modal title={`Book freight forwarder — ${po.po_number} · ${targetName(target)}`} onClose={onClose}>
      {ffs && active.length === 0 && <Alert tone="w" icon="ti-alert-triangle">No approved forwarders yet. An Admin can add them in Settings → Freight forwarders.</Alert>}
      <div className="fg2">
        <Field label="Approved freight forwarder">
          <select className="fi" value={f.forwarder_id || active[0]?.id || ''} onChange={(e) => setF({ ...f, forwarder_id: Number(e.target.value) })}>
            {active.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.modes})</option>)}
          </select>
        </Field>
        <Field label="Mode"><select className="fi" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option>Sea</option><option>Air</option><option>Road</option></select></Field>
        <Field label="Origin (collection / port)"><input className="fi" value={f.origin} placeholder={po.incoterms === 'EXW' ? "Supplier's premises" : 'e.g. Hamburg port'} onChange={(e) => setF({ ...f, origin: e.target.value })} /></Field>
        <Field label="Destination"><input className="fi" value={f.destination} onChange={(e) => setF({ ...f, destination: e.target.value })} /></Field>
        <Field label="Cargo ready date"><input className="fi" type="date" value={f.cargo_ready_date} onChange={(e) => setF({ ...f, cargo_ready_date: e.target.value })} /></Field>
        <Field label="Cargo details"><input className="fi" value={f.cargo_details} placeholder="Packages, weight, dimensions" onChange={(e) => setF({ ...f, cargo_details: e.target.value })} /></Field>
      </div>
      <div className="actions"><button className="btn btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-p btn-sm" disabled={busy || active.length === 0} onClick={save}>Create and continue to send</button></div>
    </Modal>
  );
}

function ConfirmBookingModal({ po, booking, onClose, onSaved }: { po: PO; booking: Booking; onClose: () => void; onSaved: (po: PO) => void }) {
  const [f, setF] = useState({ booking_ref: '', vessel: '', etd: '', eta: '' });
  const { busy, run } = useAction();
  const save = async () => {
    const r = await run(() => api.post<PO>(`/pos/${po.id}/bookings/${booking.id}/confirm`, f), '✓ Booking confirmed — ETA is now tracked');
    if (r) onSaved(r);
  };
  return (
    <Modal title={`Log confirmed booking — ${booking.forwarder_name}`} onClose={onClose}>
      <div className="fg2">
        <Field label="Booking reference"><input className="fi" value={f.booking_ref} onChange={(e) => setF({ ...f, booking_ref: e.target.value })} /></Field>
        <Field label={booking.mode === 'Air' ? 'Flight' : 'Vessel / voyage'}><input className="fi" value={f.vessel} onChange={(e) => setF({ ...f, vessel: e.target.value })} /></Field>
        <Field label="ETD"><input className="fi" type="date" value={f.etd} onChange={(e) => setF({ ...f, etd: e.target.value })} /></Field>
        <Field label="ETA"><input className="fi" type="date" value={f.eta} onChange={(e) => setF({ ...f, eta: e.target.value })} /></Field>
      </div>
      <p className="small muted">LMP alerts the team 3 days before the ETA to prepare customs pre-filing.</p>
      <div className="actions"><button className="btn btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-p btn-sm" disabled={busy} onClick={save}>Confirm booking</button></div>
    </Modal>
  );
}

function LinkModal({ po, target, onClose, onSaved, onEmail }: { po: PO; target: FollowupTarget; onClose: () => void; onSaved: (po: PO) => void; onEmail: (n: SupplierNotice) => void }) {
  const [f, setF] = useState({ supplier_email: '', days_valid: 14 });
  const [created, setCreated] = useState<SupplierNotice | null>(null);
  const { busy, run } = useAction();
  const toast = useToast();
  const save = async () => {
    const r = await run(() => api.post<PO>(`/pos/${po.id}/supplier-links`, { ...f, consignment_id: target.consignment_id }), '✓ Supplier link created');
    if (r) { onSaved(r); setCreated(r.supplier_notices!.find((n) => n.consignment_id === target.consignment_id && n.status === 'Awaiting Supplier') ?? null); }
  };
  return (
    <Modal title={`Supplier shipment notification — ${po.po_number} · ${targetName(target)}`} onClose={onClose}>
      {!created ? (
        <>
          <p className="small muted">{po.vendor} gets a private link to submit the shipping date, BL/AWB, ETD, ETA and vessel/flight. No account is needed, and the link only shows this shipment.</p>
          <div className="fg2">
            <Field label="Supplier contact email (optional)"><input className="fi" type="email" value={f.supplier_email} onChange={(e) => setF({ ...f, supplier_email: e.target.value })} /></Field>
            <Field label="Link valid for (days)"><input className="fi" type="number" min={1} max={90} value={f.days_valid} onChange={(e) => setF({ ...f, days_valid: Number(e.target.value) })} /></Field>
          </div>
          <div className="actions"><button className="btn btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-p btn-sm" disabled={busy} onClick={save}>Create link</button></div>
        </>
      ) : (
        <>
          <Alert tone="s" icon="ti-circle-check">Link ready. Email it to {created.supplier_email || 'the supplier'} next. You'll get a notification here when they submit.</Alert>
          <div className="row"><input className="fi" readOnly value={supplierUrl(created.token)} onFocus={(e) => e.target.select()} />
            <button className="btn btn-p btn-sm" onClick={async () => { await navigator.clipboard?.writeText(supplierUrl(created.token)).catch(() => {}); toast('✓ Supplier link copied'); }}><i className="ti ti-copy" />Copy</button></div>
          <div className="actions"><button className="btn btn-sm" onClick={onClose}>Later</button><button className="btn btn-p btn-sm" onClick={() => onEmail(created)}><i className="ti ti-send" />Email to supplier</button></div>
        </>
      )}
    </Modal>
  );
}

function ReviewModal({ po, notice, onClose, onSaved }: { po: PO; notice: SupplierNotice; onClose: () => void; onSaved: (po: PO) => void }) {
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  const send = async (action: 'confirm' | 'correction') => {
    const r = await run(() => api.post<PO>(`/pos/${po.id}/supplier-links/${notice.id}/review`, { action, note }),
      action === 'confirm' ? '✓ Shipment details confirmed and applied' : 'Correction request sent to supplier link');
    if (r) onSaved(r);
  };
  const rows: [string, string][] = [
    ['Shipping date', fmtDate(notice.ship_date)], ['BL / AWB', notice.bl_awb], ['Mode', notice.mode], ['Vessel / flight', notice.vessel],
    ['ETD', fmtDate(notice.etd)], ['ETA', fmtDate(notice.eta)],
  ];
  return (
    <Modal title={`Review supplier submission — ${po.po_number}${notice.consignment_seq ? ` · Consignment ${notice.consignment_seq}` : ''}`} onClose={onClose}>
      <div className="dg">{rows.map(([l, v]) => <div className="df" key={l}><div className="dl">{l}</div><div className="dv">{v || '—'}</div></div>)}</div>
      {notice.supplier_note && <Alert tone="a" icon="ti-message">Supplier note: {notice.supplier_note}</Alert>}
      <div className="dl" style={{ marginBottom: 6 }}>Attachments from supplier</div>
      {notice.files?.length ? (
        <div style={{ marginBottom: 12 }}>
          {notice.files.map((f) => (
            <div className="row sp-file" key={f.id}>
              <i className="ti ti-file-text" /><div style={{ flex: 1 }}><a href={fileUrl(f.file_id)} target="_blank" rel="noreferrer"><strong>{f.original_name}</strong></a> <span className="small muted">· {f.doc_type} · {(f.size_bytes / 1024 / 1024).toFixed(2)} MB</span></div>
            </div>
          ))}
          <div className="small muted" style={{ marginTop: 4 }}>On confirm, these are added to the PO documents.</div>
        </div>
      ) : <div className="small muted" style={{ marginBottom: 12 }}>No files attached.</div>}
      <Field label="Note to supplier (needed for a correction)"><textarea className="fi" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="actions">
        <button className="btn btn-sm" onClick={onClose}>Close</button>
        <button className="btn btn-d btn-sm" disabled={busy} onClick={() => send('correction')}>Request correction</button>
        <button className="btn btn-p btn-sm" disabled={busy} onClick={() => send('confirm')}><i className="ti ti-check" />Confirm details</button>
      </div>
    </Modal>
  );
}
