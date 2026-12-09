import { useState } from 'react';
import { api, fileUrl } from '../api';
import { useAuth } from '../auth';
import type { Booking, CustomerLink, ExportTarget, Forwarder, PO, Rfq, SO } from '../types';
import { QuotesModal, RfqModal, RfqSendModal } from './Rfq';
import { CommunicationLog, SendMessageModal, SentStatus } from './SendMessage';
import { Alert, Badge, Field, fmtDate, Modal, useAction, useApi, useToast } from './ui';

const customerUrl = (token: string) => `${window.location.origin}/customer/${token}`;
const targetName = (t: { seq: number | null }) => (t.seq ? `Consignment ${t.seq}` : 'Whole SO');
const EXPORT_TERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CPT', 'CIF', 'CIP', 'DAP', 'DPU', 'DDP'];

/** Export Incoterm routing, from Fabtech's side as the seller: who books freight, export clearance, insurance, and the LO's follow-up per shipment. */
export function ExportFollowup({ so, onChange }: { so: SO; onChange: (so: SO) => void }) {
  const { can } = useAuth();
  const editable = can('shipment:update');
  const fu = so.followup!;
  const rule = fu.rule;
  const { busy, run } = useAction();
  // The shared RFQ / message screens take a PO-shaped order: give them the SO under the same names.
  const asPo = { ...so, po_number: so.so_number } as unknown as PO;
  const save = (r: unknown) => onChange(r as SO);
  const [details, setDetails] = useState<{ incoterms: string; logistics_officer_id: number | null } | null>(null);
  const [booking, setBooking] = useState<ExportTarget | null>(null);
  const [confirm, setConfirm] = useState<Booking | null>(null);
  const [link, setLink] = useState<ExportTarget | null>(null);
  const [review, setReview] = useState<CustomerLink | null>(null);
  const [rfqNew, setRfqNew] = useState<ExportTarget | null>(null);
  const [rfqSend, setRfqSend] = useState<Rfq | null>(null);
  const [quotes, setQuotes] = useState<number | null>(null);
  const quotesRfq = quotes ? so.rfqs?.find((x) => x.id === quotes) ?? null : null;
  const [send, setSend] = useState<{ kind: 'bookings' | 'customer-links'; refId: number; title: string } | null>(null);
  const sendBooking = (b: Booking) => setSend({ kind: 'bookings', refId: b.id, title: `Send export booking request to ${b.forwarder_name}` });
  const sendLink = (l: CustomerLink) => setSend({ kind: 'customer-links', refId: l.id, title: `Email ${collection ? 'collection' : 'booking'} details link to ${so.customer}` });
  const officers = useApi<{ id: number; name: string; role: string }[]>(editable ? '/settings/users/officers' : null);
  const collection = !!rule?.codes.includes('EXW');

  const act = async (fn: () => Promise<SO>, msg: string) => {
    const r = await run(fn, msg);
    if (r) onChange(r);
    return r;
  };
  const preship = fu.targets.filter((t) => t.preship);

  return (
    <>
      <div className="section-title"><i className="ti ti-route" /> Export follow-up — Incoterm routing (Fabtech as seller)</div>
      {preship.map((t) => (
        <Alert key={`ps-${t.consignment_id}`} tone="w" icon="ti-alarm">
          <strong>Export declaration and documents:</strong> {targetName(t)} {t.days_to_due! < 0 ? `was due ${-t.days_to_due!} day${t.days_to_due === -1 ? '' : 's'} ago` : t.days_to_due === 0 ? 'is due today' : `is due in ${t.days_to_due} day${t.days_to_due === 1 ? '' : 's'}`} ({fmtDate(t.due)}).
          {' '}File the export BOE and get the commercial invoice, packing list{rule?.codes.some((c) => ['CIF', 'CIP'].includes(c)) ? ', insurance certificate' : ''} and certificate of origin ready.
        </Alert>
      ))}
      <div className="card fu-rule">
        <div className="fu-grid ex">
          <div><div className="dl">Incoterm</div><div className="dv">{so.incoterms ? <Badge c="ba">{so.incoterms}</Badge> : <Badge c="bd">Missing</Badge>} <span className="small muted">{rule?.label}</span></div></div>
          <div><div className="dl">Main freight</div><div className="dv">{rule?.freight ?? '—'}</div></div>
          <div><div className="dl">Export clearance</div><div className="dv">{rule?.export_clearance ?? '—'}</div></div>
          <div><div className="dl">Cargo insurance</div><div className="dv">{rule?.insurance ?? '—'}{rule?.insurance_required && so.insurance_ref && <div className="small muted">Policy {so.insurance_ref}</div>}</div></div>
          <div><div className="dl">Import clearance</div><div className="dv">{rule?.import_clearance ?? '—'}</div></div>
          <div><div className="dl">Logistics Officer</div><div className="dv">{so.logistics_officer_name ?? <span className="muted">Not assigned (all LOs notified)</span>}</div></div>
        </div>
        <div className="fu-action">
          <i className={`ti ${rule?.workflow === 'booking' ? 'ti-ship' : rule ? 'ti-mail-forward' : 'ti-alert-triangle'}`} />
          <div style={{ flex: 1 }}>
            <strong>{rule ? rule.action : 'No Incoterm on this SO, so the follow-up cannot be routed.'}</strong>
            <div className="small muted">{rule
              ? `Triggered by: ${rule.trigger}. ${rule.workflow === 'booking'
                ? `Get quotes or book an approved forwarder for each shipment${rule.insurance_required ? ', and record the insurance policy' : ''}${rule.seller_import_clearance ? '. Destination clearance and duties are on Fabtech too' : ''}.`
                : `Send ${so.customer} a link to give us ${collection ? 'their collection date and transporter' : "their forwarder's booking, vessel and cut-off"}.`}`
              : 'Set the Incoterm (it normally comes from SAP B1).'}</div>
          </div>
          {editable && <button className="btn btn-sm" onClick={() => setDetails({ incoterms: so.incoterms, logistics_officer_id: so.logistics_officer_id })}><i className="ti ti-pencil" />Incoterm / LO</button>}
        </div>
      </div>

      <div className="card flush" style={{ marginBottom: 14 }}>
        <table>
          <thead><tr><th>Shipment</th><th>Follow-up status</th><th>{fu.workflow === 'customer' ? "Buyer's booking / collection" : 'Freight booking'}</th><th>Cut-off · ETD → ETA</th><th className="num">Action</th></tr></thead>
          <tbody>
            {fu.targets.map((t) => {
              const b = t.booking ? so.bookings?.find((x) => x.id === t.booking!.id) ?? null : null;
              const l = t.link ? so.customer_links?.find((x) => x.id === t.link!.id) ?? null : null;
              const cons = so.consignments?.find((c) => c.id === t.consignment_id);
              const ship = cons ?? so;
              const rq = fu.workflow === 'booking' && !b ? so.rfqs?.find((x) => x.status === 'Open' && (x.consignment_id ?? null) === (t.consignment_id ?? null)) ?? null : null;
              const rqQuoted = rq ? rq.recipients.filter((x) => x.quote_amount !== null).length : 0;
              const open = l && ['Awaiting Customer', 'Correction Requested'].includes(l.status);
              return (
                <tr key={t.consignment_id ?? 0}>
                  <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{targetName(t)}</td>
                  <td><Badge c={t.tone}>{t.label}</Badge>{t.preship && <> <Badge c="bw" icon="ti-alarm">Docs due</Badge></>}</td>
                  <td className="small">
                    {b && (
                      <>
                        <div><strong>{b.forwarder_name}</strong> · {b.mode} · {b.origin} → {b.destination}</div>
                        <div className="muted">{b.status === 'Confirmed' ? `Ref ${b.booking_ref} · ${b.vessel}${(b as any).insurance_ref ? ` · Ins. ${(b as any).insurance_ref}` : ''}` : `Requested ${fmtDate(b.requested_at)} · cargo ready ${fmtDate(b.cargo_ready_date)}`}</div>
                        {b.status === 'Requested' && <SentStatus m={b.last_message} />}
                      </>
                    )}
                    {rq && (
                      <>
                        <div><strong>Quote request to {rq.recipients.length} forwarder{rq.recipients.length === 1 ? '' : 's'}</strong> · {rq.mode} · {rq.origin} → {rq.destination}</div>
                        <div className="muted">{rqQuoted}/{rq.recipients.length} quoted{rq.quote_due && ` · due ${fmtDate(rq.quote_due)}`}{rq.packing_name && <> · <i className="ti ti-paperclip" />{rq.packing_name}</>}</div>
                        {rq.last_message ? <SentStatus m={rq.last_message} /> : <div style={{ color: 'var(--warning)' }}>Not sent yet</div>}
                      </>
                    )}
                    {l && (l.status === 'Submitted' || l.status === 'Confirmed'
                      ? <><div><strong>{l.forwarder_name}</strong>{l.booking_ref && ` · Ref ${l.booking_ref}`} · {l.mode}{l.vessel && ` · ${l.vessel}`}</div>
                        <div className="muted">{collection ? `Collects ${fmtDate(l.collection_date)}` : `Submitted ${fmtDate(l.submitted_at)}`} · {l.forwarder_contact}{l.files?.length ? ` · ${l.files.length} file${l.files.length === 1 ? '' : 's'}` : ''}</div></>
                      : <><div>{l.customer_email || 'Link created'} · expires {fmtDate(l.expires_at)}</div>{l.status === 'Correction Requested' && <div className="muted">Asked: “{l.review_note}”</div>}<SentStatus m={l.last_message} /></>)}
                    {!b && !l && !rq && <span className="muted">—</span>}
                  </td>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>
                    {ship.cutoff_date ? <>Cut-off {fmtDate(ship.cutoff_date)}<br /></> : null}
                    {ship.etd || ship.eta ? `${fmtDate(ship.etd)} → ${fmtDate(ship.eta)}` : <span className="muted">Ship by {fmtDate(cons?.dispatch_date ?? so.ship_date)}</span>}
                  </td>
                  <td className="num">
                    {editable && !t.shipped && rule && (
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        {fu.workflow === 'booking' && !b && !rq && <button className="btn btn-p btn-sm" onClick={() => setRfqNew(t)}><i className="ti ti-file-dollar" />Request quotes</button>}
                        {fu.workflow === 'booking' && !b && !rq && <button className="btn btn-sm" onClick={() => setBooking(t)}><i className="ti ti-ship" />Book directly</button>}
                        {rq && <button className={`btn btn-sm ${rq.last_message ? '' : 'btn-p'}`} onClick={() => setRfqSend(rq)}><i className="ti ti-send" />{rq.last_message ? 'Send again' : 'Send RFQ'}</button>}
                        {rq && <button className={`btn btn-sm ${rq.last_message && rqQuoted === rq.recipients.length ? 'btn-p' : ''}`} onClick={() => setQuotes(rq.id)}><i className="ti ti-scale" />Quotes ({rqQuoted}/{rq.recipients.length})</button>}
                        {rq && <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post<SO>(`/sos/${so.id}/rfqs/${rq.id}/cancel`), 'Quote request cancelled')}>Cancel</button>}
                        {b?.status === 'Requested' && <button className={`btn btn-sm ${b.last_message ? '' : 'btn-p'}`} onClick={() => sendBooking(b)}><i className="ti ti-send" />{b.last_message ? 'Send again' : 'Send to forwarder'}</button>}
                        {b?.status === 'Requested' && <button className="btn btn-s btn-sm" onClick={() => setConfirm(b)}><i className="ti ti-check" />Log confirmation</button>}
                        {t.state === 'insurance_needed' && b && <button className="btn btn-p btn-sm" onClick={() => setConfirm(b)}><i className="ti ti-shield-check" />Add insurance</button>}
                        {b && <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post<SO>(`/sos/${so.id}/bookings/${b.id}/cancel`), 'Booking cancelled')}>Cancel</button>}
                        {fu.workflow === 'customer' && !l && <button className="btn btn-p btn-sm" onClick={() => setLink(t)}><i className="ti ti-link" />Create customer link</button>}
                        {open && <>
                          <button className={`btn btn-sm ${l!.last_message ? '' : 'btn-p'}`} onClick={() => sendLink(l!)}><i className="ti ti-send" />{l!.last_message ? 'Email again' : 'Email customer'}</button>
                          <CopyLink token={l!.token} />
                        </>}
                        {l?.status === 'Submitted' && <button className="btn btn-p btn-sm" onClick={() => setReview(l)}><i className="ti ti-clipboard-check" />Review</button>}
                        {l && ['Awaiting Customer', 'Correction Requested', 'Submitted'].includes(l.status) && (
                          <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post<SO>(`/sos/${so.id}/customer-links/${l.id}/revoke`), 'Customer link withdrawn')}>Revoke</button>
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

      <CommunicationLog messages={so.messages ?? []} />

      {details && (
        <Modal title="Incoterm and Logistics Officer" onClose={() => setDetails(null)}>
          <div className="fg2">
            <Field label="Incoterm (Incoterms 2020)">
              <select className="fi" value={details.incoterms} onChange={(e) => setDetails({ ...details, incoterms: e.target.value })}>
                <option value="">— not set —</option>
                {EXPORT_TERMS.map((c) => <option key={c}>{c}</option>)}
                {details.incoterms && !EXPORT_TERMS.includes(details.incoterms) && <option>{details.incoterms}</option>}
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
            <button className="btn btn-p btn-sm" disabled={busy} onClick={async () => (await act(() => api.patch<SO>(`/sos/${so.id}/details`, details), '✓ Saved')) && setDetails(null)}>Save</button>
          </div>
        </Modal>
      )}
      {booking && <BookingModal so={so} target={booking} onClose={() => setBooking(null)} onSaved={(r) => {
        onChange(r); setBooking(null);
        const nb = r.bookings?.find((x) => x.status === 'Requested' && (x.consignment_id ?? null) === (booking.consignment_id ?? null));
        if (nb) sendBooking(nb);
      }} />}
      {rfqNew && <RfqModal base="sos" po={asPo} target={rfqNew} onClose={() => setRfqNew(null)} onSaved={(r) => {
        save(r); setRfqNew(null);
        const nr = (r as unknown as SO).rfqs?.find((x) => x.status === 'Open' && (x.consignment_id ?? null) === (rfqNew.consignment_id ?? null));
        if (nr) setRfqSend(nr);
      }} />}
      {rfqSend && <RfqSendModal base="sos" po={asPo} rfq={rfqSend} onClose={() => setRfqSend(null)} onSaved={save} />}
      {quotesRfq && <QuotesModal base="sos" po={asPo} rfq={quotesRfq} onClose={() => setQuotes(null)} onSaved={save} onAwarded={(r) => {
        save(r); setQuotes(null);
        const nb = (r as unknown as SO).bookings?.find((x) => x.status === 'Requested' && (x.consignment_id ?? null) === (quotesRfq.consignment_id ?? null));
        if (nb) sendBooking(nb);
      }} />}
      {confirm && <ConfirmBookingModal so={so} booking={confirm} onClose={() => setConfirm(null)} onSaved={(r) => { onChange(r); setConfirm(null); }} />}
      {link && <LinkModal so={so} target={link} collection={collection} onClose={() => setLink(null)} onSaved={onChange} onEmail={(n) => { setLink(null); sendLink(n); }} />}
      {send && <SendMessageModal base="sos" po={so} kind={send.kind} refId={send.refId} title={send.title} onClose={() => setSend(null)} onSaved={save} />}
      {review && <ReviewModal so={so} link={review} collection={collection} onClose={() => setReview(null)} onSaved={(r) => { onChange(r); setReview(null); }} />}
    </>
  );
}

function CopyLink({ token }: { token: string }) {
  const toast = useToast();
  return (
    <button className="btn btn-sm" onClick={async () => { await navigator.clipboard?.writeText(customerUrl(token)).catch(() => {}); toast('✓ Customer link copied'); }}>
      <i className="ti ti-copy" />Copy link
    </button>
  );
}

function BookingModal({ so, target, onClose, onSaved }: { so: SO; target: ExportTarget; onClose: () => void; onSaved: (so: SO) => void }) {
  const { data: ffs } = useApi<Forwarder[]>('/settings/forwarders');
  const cons = so.consignments?.find((c) => c.id === target.consignment_id);
  const [f, setF] = useState({ forwarder_id: 0, mode: 'Sea', origin: 'Fabtech, Sharjah (via Jebel Ali)', destination: so.destination ?? '', cargo_ready_date: cons?.dispatch_date ?? so.ship_date ?? '', cargo_details: cons?.weight ? `Weight ${cons.weight}` : '' });
  const { busy, run } = useAction();
  const active = (ffs ?? []).filter((x) => x.active);
  const save = async () => {
    const r = await run(() => api.post<SO>(`/sos/${so.id}/bookings`, {
      ...f, forwarder_id: f.forwarder_id || active[0]?.id, consignment_id: target.consignment_id, cargo_ready_date: f.cargo_ready_date || null,
    }), '✓ Booking request created');
    if (r) onSaved(r);
  };
  return (
    <Modal title={`Book export freight — ${so.so_number} · ${targetName(target)}`} onClose={onClose}>
      {ffs && active.length === 0 && <Alert tone="w" icon="ti-alert-triangle">No approved forwarders yet. An Admin can add them in Settings → Freight forwarders.</Alert>}
      <div className="fg2">
        <Field label="Approved freight forwarder">
          <select className="fi" value={f.forwarder_id || active[0]?.id || ''} onChange={(e) => setF({ ...f, forwarder_id: Number(e.target.value) })}>
            {active.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.modes})</option>)}
          </select>
        </Field>
        <Field label="Mode"><select className="fi" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option>Sea</option><option>Air</option><option>Road</option></select></Field>
        <Field label="Origin (our premises / port)"><input className="fi" value={f.origin} onChange={(e) => setF({ ...f, origin: e.target.value })} /></Field>
        <Field label={`Destination (${so.incoterms} named place)`}><input className="fi" value={f.destination} onChange={(e) => setF({ ...f, destination: e.target.value })} /></Field>
        <Field label="Cargo ready date"><input className="fi" type="date" value={f.cargo_ready_date} onChange={(e) => setF({ ...f, cargo_ready_date: e.target.value })} /></Field>
        <Field label="Cargo details"><input className="fi" value={f.cargo_details} placeholder="Packages, weight, dimensions" onChange={(e) => setF({ ...f, cargo_details: e.target.value })} /></Field>
      </div>
      <div className="actions"><button className="btn btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-p btn-sm" disabled={busy || active.length === 0} onClick={save}>Create and continue to send</button></div>
    </Modal>
  );
}

function ConfirmBookingModal({ so, booking, onClose, onSaved }: { so: SO; booking: Booking & { insurance_ref?: string }; onClose: () => void; onSaved: (so: SO) => void }) {
  const ins = !!so.followup?.rule?.insurance_required;
  const [f, setF] = useState({ booking_ref: booking.booking_ref ?? '', vessel: booking.vessel ?? '', cutoff_date: '', etd: booking.etd ?? '', eta: booking.eta ?? '', insurance_ref: booking.insurance_ref || so.insurance_ref || '' });
  const { busy, run } = useAction();
  const go = async () => {
    const r = await run(() => api.post<SO>(`/sos/${so.id}/bookings/${booking.id}/confirm`, f), '✓ Booking confirmed — cut-off and ETD are now tracked');
    if (r) onSaved(r);
  };
  return (
    <Modal title={`Log confirmed booking — ${booking.forwarder_name}`} onClose={onClose}>
      <div className="fg2">
        <Field label="Booking reference"><input className="fi" value={f.booking_ref} onChange={(e) => setF({ ...f, booking_ref: e.target.value })} /></Field>
        <Field label={booking.mode === 'Air' ? 'Flight' : 'Vessel / voyage'}><input className="fi" value={f.vessel} onChange={(e) => setF({ ...f, vessel: e.target.value })} /></Field>
        <Field label="Cargo cut-off"><input className="fi" type="date" value={f.cutoff_date} onChange={(e) => setF({ ...f, cutoff_date: e.target.value })} /></Field>
        <Field label="ETD"><input className="fi" type="date" value={f.etd} onChange={(e) => setF({ ...f, etd: e.target.value })} /></Field>
        <Field label="ETA at destination"><input className="fi" type="date" value={f.eta} onChange={(e) => setF({ ...f, eta: e.target.value })} /></Field>
        <Field label={ins ? `Insurance policy / certificate (required for ${so.incoterms})` : 'Insurance policy (optional)'}><input className="fi" value={f.insurance_ref} onChange={(e) => setF({ ...f, insurance_ref: e.target.value })} /></Field>
      </div>
      <p className="small muted">LMP alerts the team 3 days before the cut-off (or ETD) to file the export declaration and get the documents ready.</p>
      <div className="actions"><button className="btn btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-p btn-sm" disabled={busy} onClick={go}>Confirm booking</button></div>
    </Modal>
  );
}

function LinkModal({ so, target, collection, onClose, onSaved, onEmail }: { so: SO; target: ExportTarget; collection: boolean; onClose: () => void; onSaved: (so: SO) => void; onEmail: (l: CustomerLink) => void }) {
  const [f, setF] = useState({ customer_email: '', days_valid: 14 });
  const [created, setCreated] = useState<CustomerLink | null>(null);
  const { busy, run } = useAction();
  const toast = useToast();
  const go = async () => {
    const r = await run(() => api.post<SO>(`/sos/${so.id}/customer-links`, { ...f, consignment_id: target.consignment_id }), '✓ Customer link created');
    if (r) { onSaved(r); setCreated(r.customer_links!.find((n) => (n.consignment_id ?? null) === (target.consignment_id ?? null) && n.status === 'Awaiting Customer') ?? null); }
  };
  return (
    <Modal title={`Customer ${collection ? 'collection' : 'booking'} details — ${so.so_number} · ${targetName(target)}`} onClose={onClose}>
      {!created ? (
        <>
          <p className="small muted">{so.customer} gets a private link to tell us {collection
            ? 'when and with whom they will collect (date, transporter or forwarder, contact).'
            : "their forwarder's booking: forwarder, booking ref, vessel/flight, cargo cut-off, ETD and ETA."} No account is needed, and the link only shows this shipment.</p>
          <div className="fg2">
            <Field label="Customer contact email (optional)"><input className="fi" type="email" value={f.customer_email} onChange={(e) => setF({ ...f, customer_email: e.target.value })} /></Field>
            <Field label="Link valid for (days)"><input className="fi" type="number" min={1} max={90} value={f.days_valid} onChange={(e) => setF({ ...f, days_valid: Number(e.target.value) })} /></Field>
          </div>
          <div className="actions"><button className="btn btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-p btn-sm" disabled={busy} onClick={go}>Create link</button></div>
        </>
      ) : (
        <>
          <Alert tone="s" icon="ti-circle-check">Link ready. Email it to {created.customer_email || 'the customer'} next. You'll get a notification here when they submit.</Alert>
          <div className="row"><input className="fi" readOnly value={customerUrl(created.token)} onFocus={(e) => e.target.select()} />
            <button className="btn btn-p btn-sm" onClick={async () => { await navigator.clipboard?.writeText(customerUrl(created.token)).catch(() => {}); toast('✓ Customer link copied'); }}><i className="ti ti-copy" />Copy</button></div>
          <div className="actions"><button className="btn btn-sm" onClick={onClose}>Later</button><button className="btn btn-p btn-sm" onClick={() => onEmail(created)}><i className="ti ti-send" />Email to customer</button></div>
        </>
      )}
    </Modal>
  );
}

function ReviewModal({ so, link, collection, onClose, onSaved }: { so: SO; link: CustomerLink; collection: boolean; onClose: () => void; onSaved: (so: SO) => void }) {
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  const go = async (action: 'confirm' | 'correction') => {
    const r = await run(() => api.post<SO>(`/sos/${so.id}/customer-links/${link.id}/review`, { action, note }),
      action === 'confirm' ? '✓ Customer details confirmed and applied to the shipment' : 'Correction request sent to the customer link');
    if (r) onSaved(r);
  };
  const rows: [string, string][] = collection
    ? [['Collected by', link.forwarder_name], ['Contact', link.forwarder_contact], ['Mode', link.mode], ['Collection date', fmtDate(link.collection_date)], ['Booking ref', link.booking_ref], ['ETD', fmtDate(link.etd)]]
    : [['Forwarder', link.forwarder_name], ['Contact', link.forwarder_contact], ['Booking ref', link.booking_ref], ['Mode', link.mode], ['Vessel / flight', link.vessel],
      ['Cargo cut-off', fmtDate(link.cutoff_date)], ['ETD', fmtDate(link.etd)], ['ETA', fmtDate(link.eta)]];
  return (
    <Modal title={`Review customer submission — ${so.so_number}${link.consignment_seq ? ` · Consignment ${link.consignment_seq}` : ''}`} onClose={onClose}>
      <div className="dg">{rows.map(([l, v]) => <div className="df" key={l}><div className="dl">{l}</div><div className="dv">{v || '—'}</div></div>)}</div>
      {link.customer_note && <Alert tone="a" icon="ti-message">Customer note: {link.customer_note}</Alert>}
      <div className="dl" style={{ marginBottom: 6 }}>Attachments from customer</div>
      {link.files?.length ? (
        <div style={{ marginBottom: 12 }}>
          {link.files.map((f) => (
            <div className="row sp-file" key={f.file_id}>
              <i className="ti ti-file-text" /><div style={{ flex: 1 }}><a href={fileUrl(f.file_id)} target="_blank" rel="noreferrer"><strong>{f.original_name}</strong></a> <span className="small muted">· {f.doc_type} · {(f.size_bytes / 1024 / 1024).toFixed(2)} MB</span></div>
            </div>
          ))}
          <div className="small muted" style={{ marginTop: 4 }}>On confirm, these are added to the SO documents.</div>
        </div>
      ) : <div className="small muted" style={{ marginBottom: 12 }}>No files attached.</div>}
      <Field label="Note to customer (needed for a correction)"><textarea className="fi" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="actions">
        <button className="btn btn-sm" onClick={onClose}>Close</button>
        <button className="btn btn-d btn-sm" disabled={busy} onClick={() => go('correction')}>Request correction</button>
        <button className="btn btn-p btn-sm" disabled={busy} onClick={() => go('confirm')}><i className="ti ti-check" />Confirm details</button>
      </div>
    </Modal>
  );
}
