import { Fragment, useEffect, useState } from 'react';
import { api } from '../api';
import type { OutboundMessage, PO } from '../types';
import { Alert, Badge, Field, fmtDateTime, Loading, Modal, useAction } from './ui';

interface Preview { to: string; cc: string; subject: string; body: string; missing: string; can_send: boolean }

/** Booking request to a forwarder, or supplier link to a supplier: send from LMP, or open in the user's own Outlook. */
export function SendMessageModal({ po, kind, refId, title, onClose, onSaved, base = 'pos' }: {
  po: { id: number }; kind: 'bookings' | 'supplier-links' | 'customer-links'; refId: number; title: string; onClose: () => void; onSaved: (po: PO) => void; base?: 'pos' | 'sos';
}) {
  const url = `/${base}/${po.id}/${kind}/${refId}/message`;
  const [p, setP] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [to, setTo] = useState('');
  const { busy, run } = useAction();
  useEffect(() => {
    api.get<Preview>(url).then((r) => { setP(r); setTo(r.to); }).catch((e) => setErr(e.message));
  }, [url]);

  const outlook = async () => {
    if (!p) return;
    const q = new URLSearchParams({ cc: p.cc, subject: p.subject, body: p.body }).toString().replace(/\+/g, '%20');
    window.location.href = `mailto:${encodeURIComponent(to)}?${q}`;
    const r = await run(() => api.post<PO>(url, { method: 'outlook', to }), 'Opened in your mail app. LMP logged it as prepared.');
    if (r) { onSaved(r); onClose(); }
  };
  const send = async () => {
    const r = await run(() => api.post<PO>(url, { method: 'lmp_email', to }), `✓ Email sent to ${to}`);
    if (r) { onSaved(r); onClose(); }
  };

  return (
    <Modal title={title} onClose={onClose}>
      {!p ? <Loading error={err} /> : (
        <>
          <div className="fg2">
            <Field label="To"><input className="fi" type="email" value={to} placeholder="recipient@company.com" onChange={(e) => setTo(e.target.value)} /></Field>
            <Field label="Cc (you, replies come to you)"><input className="fi" value={p.cc} readOnly /></Field>
          </div>
          {p.missing && !to && <div style={{ marginTop: 8 }}><Alert tone="w" icon="ti-alert-triangle">{p.missing}. Enter the address above.</Alert></div>}
          <div style={{ marginTop: 10 }}><Field label="Subject"><input className="fi" value={p.subject} readOnly /></Field></div>
          <div style={{ marginTop: 10 }}><Field label="Message"><pre className="msg-body">{p.body}</pre></Field></div>
          {!p.can_send && (
            <div style={{ marginTop: 10 }}>
              <Alert tone="a" icon="ti-info-circle">LMP email isn't set up yet, so use <strong>Open in Outlook</strong>: it opens this message in your mail app and LMP logs it as prepared. Once the company mail settings are added, <strong>Send from LMP</strong> sends it directly and keeps a record of the delivery.</Alert>
            </div>
          )}
          <div className="actions">
            <button className="btn btn-sm" onClick={onClose}>Cancel</button>
            <button className="btn btn-sm" disabled={busy} onClick={outlook}><i className="ti ti-mail" />Open in Outlook</button>
            <button className="btn btn-p btn-sm" disabled={busy || !p.can_send || !to} title={p.can_send ? '' : 'Email sending is not set up yet'} onClick={send}><i className="ti ti-send" />Send from LMP</button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** One-line status of the last message for a booking or supplier link. */
export function SentStatus({ m }: { m: OutboundMessage | null | undefined }) {
  if (!m) return <span className="sent-none"><i className="ti ti-mail-off" /> Not sent yet</span>;
  if (m.method === 'lmp_email') return <span className="sent-ok"><i className="ti ti-mail-check" /> Emailed to {m.to_addr} · {fmtDateTime(m.created_at)}</span>;
  return <span className="sent-prep"><i className="ti ti-mail-forward" /> Opened in Outlook{m.to_addr ? ` for ${m.to_addr}` : ''} · {fmtDateTime(m.created_at)}</span>;
}

const KIND: Record<OutboundMessage['kind'], string> = { booking_request: 'Booking request', rfq: 'Quote request', supplier_link: 'Supplier link', customer_link: 'Customer link' };
const PAGE = 5;

/** Collapsed to a one-line summary by default; drill down to the messages, filter by kind, then open one to read it. */
export function CommunicationLog({ messages }: { messages: OutboundMessage[] }) {
  const [expanded, setExpanded] = useState(() => localStorage.getItem('lmpCommLog') === 'open');
  const [open, setOpen] = useState<number | null>(null);
  const [kind, setKind] = useState<string>('all');
  const [all, setAll] = useState(false);
  if (!messages.length) return null;
  const toggle = () => { localStorage.setItem('lmpCommLog', expanded ? 'closed' : 'open'); setExpanded(!expanded); };
  const counts = Object.entries(KIND).map(([k, l]) => ({ k, l, n: messages.filter((m) => m.kind === k).length })).filter((x) => x.n);
  const failed = messages.filter((m) => m.status === 'failed').length;
  const last = messages[0];
  const rows = messages.filter((m) => kind === 'all' || m.kind === kind);
  const shown = all ? rows : rows.slice(0, PAGE);
  return (
    <div className={`clog ${expanded ? 'on' : ''}`}>
      <button className="clog-head" onClick={toggle} aria-expanded={expanded}>
        <i className={`ti ti-chevron-${expanded ? 'down' : 'right'}`} />
        <span className="clog-title">Communication log</span>
        <span className="clog-n">{messages.length}</span>
        <span className="clog-sum">
          {counts.map((c) => <span key={c.k}>{c.n} {c.l.toLowerCase()}{c.n === 1 ? '' : 's'}</span>)}
          {failed > 0 && <Badge c="bd" icon="ti-alert-triangle">{failed} failed</Badge>}
        </span>
        <span className="clog-last">Last: {KIND[last.kind]} to {last.to_addr || '—'} · {fmtDateTime(last.created_at)}</span>
        <span className="clog-act">{expanded ? 'Hide' : 'Show'}</span>
      </button>
      {expanded && (
        <div className="clog-body">
          {counts.length > 1 && (
            <div className="clog-chips">
              <button className={`clog-chip${kind === 'all' ? ' on' : ''}`} onClick={() => { setKind('all'); setAll(false); }}>All <b>{messages.length}</b></button>
              {counts.map((c) => <button key={c.k} className={`clog-chip${kind === c.k ? ' on' : ''}`} onClick={() => { setKind(c.k); setAll(false); }}>{c.l} <b>{c.n}</b></button>)}
            </div>
          )}
          <table>
            <thead><tr><th>When</th><th>What</th><th>To</th><th>How</th><th>By</th><th /></tr></thead>
            <tbody>
              {shown.map((m) => (
                <Fragment key={m.id}>
                  <tr className="cl" onClick={() => setOpen(open === m.id ? null : m.id)}>
                    <td className="small" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(m.created_at)}</td>
                    <td>{KIND[m.kind]}<div className="small muted">{m.subject}{m.attachments && <> · <i className="ti ti-paperclip" />{m.attachments}</>}</div></td>
                    <td className="small">{m.to_addr || '—'}</td>
                    <td>{m.status === 'sent' ? <Badge c="bs" icon="ti-mail-check">Sent by LMP</Badge>
                      : m.status === 'failed' ? <Badge c="bd" icon="ti-alert-triangle">Failed</Badge>
                      : <Badge c="bw" icon="ti-mail-forward">Opened in Outlook</Badge>}</td>
                    <td className="small">{m.sent_by_name ?? '—'}</td>
                    <td className="num small link">{open === m.id ? 'Hide' : 'View'}</td>
                  </tr>
                  {open === m.id && (
                    <tr><td colSpan={6}>
                      {m.error && <Alert tone="d" icon="ti-alert-triangle">{m.error}</Alert>}
                      <div className="small muted">Cc: {m.cc_addr || '—'}</div>
                      <pre className="msg-body">{m.body}</pre>
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {rows.length > PAGE && (
            <button className="clog-more" onClick={() => setAll(!all)}>{all ? 'Show latest 5 only' : `Show all ${rows.length} messages`}</button>
          )}
        </div>
      )}
    </div>
  );
}
