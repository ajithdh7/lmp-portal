import { useState } from 'react';
import { api, fileUrl } from '../api';
import type { Activity, PaymentAccount } from '../types';
import { ActBadge, aed, fmtDate, useAction, useApi } from './ui';

/** The step-by-step clearance / export activities with record, N/A and edit, plus the cost summary. */
export function Activities({ activities, canRecord, locked, onSaved, totalLabel }: {
  activities: Activity[];
  canRecord: boolean;
  locked: boolean;
  onSaved: (a: Activity) => void;
  totalLabel: string;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const accounts = useApi<PaymentAccount[]>('/settings/payment-accounts').data ?? [];
  const { busy, run } = useAction();
  const editable = canRecord && !locked;

  const save = async (a: Activity, status: Activity['status'], form?: HTMLFormElement) => {
    const fd = form ? new FormData(form) : new FormData();
    fd.set('status', status);
    const receipt = fd.get('receipt');
    if (receipt instanceof File && receipt.size === 0) fd.delete('receipt');
    const r = await run(() => api.patch<Activity>(`/activities/${a.id}`, fd),
      status === 'done' ? `✓ Activity saved — ${a.name}` : status === 'na' ? `${a.name} marked N/A` : `${a.name} reopened`);
    if (r) { onSaved(r); setOpen(null); }
  };

  const done = activities.filter((a) => a.status === 'done');
  const total = done.reduce((s, a) => s + (a.amount ?? 0), 0);

  return (
    <>
      {activities.map((a, i) => (
        <div className="ac" key={a.id}>
          <div className="ac-hdr">
            <div style={{ flex: 1 }}>
              <div className="row" style={{ marginBottom: 3 }}>
                <div className={`stepno ${a.status}`}>{i + 1}</div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{a.name}</div>
              </div>
              <div className="sub"><i className="ti ti-credit-card" /> {a.account_name ?? 'No payment account'}</div>
              {a.status === 'done' && (
                <div className="sub" style={{ color: 'var(--success)', marginTop: 3, fontWeight: 500 }}>
                  <i className="ti ti-check" /> Ref: {a.reference || '—'} · {aed(a.amount)} · {fmtDate(a.paid_on)}
                  {a.receipt_file_id && <> · <a href={fileUrl(a.receipt_file_id)} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}><i className="ti ti-paperclip" />{a.receipt_name}</a></>}
                </div>
              )}
              {a.status !== 'pending' && a.updated_by_name && <div className="sub" style={{ marginTop: 2, color: 'var(--text4)' }}>by {a.updated_by_name}</div>}
            </div>
            <div className="row" style={{ flexShrink: 0 }}>
              <ActBadge s={a.status} />
              {editable && a.status === 'pending' && <button className="btn btn-sm" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? 'Cancel' : 'Record'}</button>}
              {editable && a.status === 'pending' && <button className="btn btn-sm" disabled={busy} onClick={() => save(a, 'na')}>N/A</button>}
              {editable && a.status === 'done' && <button className="btn btn-sm" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? 'Cancel' : 'Edit'}</button>}
              {editable && a.status === 'na' && <button className="btn btn-sm" disabled={busy} onClick={() => save(a, 'pending')}>Reopen</button>}
            </div>
          </div>
          {open === a.id && (
            <form className="ac-form" onSubmit={(e) => { e.preventDefault(); save(a, 'done', e.currentTarget); }}>
              <div className="fg2" style={{ marginBottom: 10 }}>
                <div><label className="fl">Reference number</label><input className="fi" name="reference" required defaultValue={a.reference} placeholder="e.g. DO-2025-441" /></div>
                <div><label className="fl">Amount (AED)</label><input className="fi" name="amount" type="number" min="0" step="0.01" defaultValue={a.amount ?? ''} placeholder="0.00" /></div>
                <div><label className="fl">Payment date</label><input className="fi" name="paid_on" type="date" defaultValue={a.paid_on ?? new Date().toISOString().slice(0, 10)} /></div>
                <div>
                  <label className="fl">Payment account</label>
                  <select className="fi" name="payment_account_id" defaultValue={a.payment_account_id ?? ''}>
                    {accounts.filter((p) => p.active || p.id === a.payment_account_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="fl">Upload receipt {a.receipt_name && <span className="muted" style={{ textTransform: 'none' }}>(current: {a.receipt_name})</span>}</label>
                  <input type="file" name="receipt" className="fi" style={{ padding: 5 }} accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.doc,.docx" />
                </div>
              </div>
              <button className="btn btn-p btn-sm" disabled={busy}><i className="ti ti-device-floppy" />{busy ? 'Saving…' : 'Save activity'}</button>
            </form>
          )}
        </div>
      ))}

      <div className="cs">
        <div style={{ fontWeight: 700, marginBottom: 10, fontSize: 13 }}>Cost summary</div>
        {done.filter((a) => a.amount).map((a) => <div className="cr" key={a.id}><span>{a.name}</span><span style={{ fontWeight: 600 }}>{aed(a.amount)}</span></div>)}
        {activities.filter((a) => a.status === 'na').map((a) => <div className="cr muted" key={a.id}><span>{a.name}</span><span>N/A</span></div>)}
        <div className="cr total"><span>{totalLabel}</span><span style={{ color: 'var(--accent)' }}>{aed(total)}</span></div>
      </div>
    </>
  );
}
