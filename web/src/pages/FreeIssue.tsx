import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, fileUrl } from '../api';
import { useAuth } from '../auth';
import { Documents } from '../components/Documents';
import { Alert, Badge, DaysLeft, Field, fmtDate, Loading, Modal, Progress, ShipBadge, StatusBadge, pct, useAction, useApi, usePage, useToast } from '../components/ui';
import type { FIConsignment, FreeIssue } from '../types';
import { Link } from 'react-router';

const DOC_TYPES = ['Commercial Invoice', 'Packing List', 'Bill of Lading / AWB', 'Certificate of Origin', 'Delivery Note', 'Other'];
const INCOTERMS = ['', 'EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'];
const UOMS = ['EA', 'SET', 'LOT', 'KG', 'MT', 'M', 'M2', 'M3', 'L', 'PKG', 'PLT', 'BOX'];
const money = (n: number, cur = 'AED') => `${cur} ${Number(n ?? 0).toLocaleString('en-AE', { maximumFractionDigits: 2 })}`;
const qty = (f: FreeIssue) => `${Number(f.quantity).toLocaleString('en-AE', { maximumFractionDigits: 3 })} ${f.uom}`;

type Draft = Record<'project_code' | 'customer' | 'invoice_ref' | 'invoice_amount' | 'currency' | 'incoterms' | 'pl_ref' | 'uom' | 'quantity' | 'origin' | 'destination' | 'ref' | 'agent_name' | 'notes', string>;
const EMPTY: Draft = { project_code: '', customer: '', invoice_ref: '', invoice_amount: '', currency: 'AED', incoterms: '', pl_ref: '', uom: 'EA', quantity: '', origin: '', destination: 'Sharjah, UAE', ref: '', agent_name: '', notes: '' };
const toDraft = (f: FreeIssue): Draft => ({ ...EMPTY, ...Object.fromEntries(Object.keys(EMPTY).map((k) => [k, String((f as any)[k] ?? '')])) } as Draft);

/** The custom fields of a free issue line, numbered as the business lists them. */
function LineForm({ d, set, withFile, file, setFile }: { d: Draft; set: (d: Draft) => void; withFile?: boolean; file?: { type: string; f: File | null }; setFile?: (x: { type: string; f: File | null }) => void }) {
  const inp = (k: keyof Draft, extra: object = {}) => <input className="fi" value={d[k]} onChange={(e) => set({ ...d, [k]: e.target.value })} {...extra} />;
  return (
    <>
      <div className="fg2 fi-grid">
        <Field label="1. Project number *">{inp('project_code', { placeholder: 'e.g. FT-2025-014' })}</Field>
        <Field label="2. Customer name *">{inp('customer')}</Field>
        <Field label="3. Invoice ref *">{inp('invoice_ref')}</Field>
        <Field label="4. Invoice amount *">
          <div className="fi-money">
            <select className="fi" value={d.currency} onChange={(e) => set({ ...d, currency: e.target.value })}>{['AED', 'USD', 'EUR', 'GBP', 'SAR', 'INR', 'CNY'].map((c) => <option key={c}>{c}</option>)}</select>
            {inp('invoice_amount', { type: 'number', min: 0, step: '0.01' })}
          </div>
        </Field>
        <Field label="5. Incoterms"><select className="fi" value={d.incoterms} onChange={(e) => set({ ...d, incoterms: e.target.value })}>{INCOTERMS.map((i) => <option key={i} value={i}>{i || '—'}</option>)}</select></Field>
        <Field label="6. PL ref">{inp('pl_ref', { placeholder: 'Packing list no.' })}</Field>
        <Field label="7. UOM *"><input className="fi" list="fi-uom" value={d.uom} onChange={(e) => set({ ...d, uom: e.target.value.toUpperCase() })} /><datalist id="fi-uom">{UOMS.map((u) => <option key={u} value={u} />)}</datalist></Field>
        <Field label="8. Quantity *">{inp('quantity', { type: 'number', min: 0, step: 'any' })}</Field>
        <Field label="9. Origin">{inp('origin', { placeholder: 'Country / port' })}</Field>
        <Field label="10. Destination">{inp('destination')}</Field>
        <Field label="Ref">{inp('ref', { placeholder: "Customer's reference" })}</Field>
        <Field label="11. Agent name">{inp('agent_name', { placeholder: 'Clearing / shipping agent' })}</Field>
      </div>
      <div style={{ marginTop: 10 }}><Field label="Notes"><textarea className="fi" rows={2} value={d.notes} onChange={(e) => set({ ...d, notes: e.target.value })} /></Field></div>
      {withFile && file && setFile && (
        <div className="fi-attach">
          <i className="ti ti-paperclip" />
          <select className="fi" style={{ width: 190 }} value={file.type} onChange={(e) => setFile({ ...file, type: e.target.value })}>{DOC_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
          <label className="btn btn-sm"><i className="ti ti-upload" />{file.f ? file.f.name : 'Choose attachment'}
            <input type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv,.doc,.docx" onChange={(e) => setFile({ ...file, f: e.target.files?.[0] ?? null })} />
          </label>
          <span className="small muted">Optional. More files can be attached to the line later.</span>
        </div>
      )}
    </>
  );
}

const valid = (d: Draft) => d.project_code.trim() && d.customer.trim() && d.invoice_ref.trim() && d.invoice_amount !== '' && d.uom.trim() && Number(d.quantity) > 0;
const payload = (d: Draft) => ({ ...d, invoice_amount: Number(d.invoice_amount), quantity: Number(d.quantity) });

async function attach(id: number, type: string, f: File) {
  const fd = new FormData();
  fd.append('doc_type', type);
  fd.append('file', f);
  return api.post<FreeIssue>(`/free-issues/${id}/documents`, fd);
}

function ClearanceCell({ f }: { f: FreeIssue }) {
  const ready = f.ready_to_clear > 0 && <Badge c="bw" icon="ti-alert-circle">{f.is_partial ? `${f.ready_to_clear} ready to clear` : 'Ready to clear'}</Badge>;
  if (!f.clearance_count) return ready || <StatusBadge s="Not Started" />;
  return (
    <div>
      <div className="row" style={{ gap: 6 }}><StatusBadge s={f.clearance_status} /><span className="small muted">{f.closed_steps}/{f.total_steps}</span></div>
      {(f.is_partial || ready) && <div className="small muted" style={{ marginTop: 3 }}>{f.is_partial ? `${f.cleared_count}/${f.consignment_count} consignments cleared` : ''} {ready}</div>}
    </div>
  );
}

const FILTERS = [['all', 'All lines'], ['open', 'Open (not cleared)'], ['partial', 'In consignments'], ['arrived', 'Arrived, no clearance']] as const;

export function FIList() {
  const nav = useNavigate();
  const { can } = useAuth();
  const toast = useToast();
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [file, setFile] = useState<{ type: string; f: File | null }>({ type: 'Commercial Invoice', f: null });
  const [attachFor, setAttachFor] = useState<FreeIssue | null>(null);
  const [attachType, setAttachType] = useState('Commercial Invoice');
  const { busy, run } = useAction();
  const all = useApi<FreeIssue[]>('/free-issues');
  const { data, error, reload } = useApi<FreeIssue[]>(`/free-issues?filter=${filter}&q=${encodeURIComponent(q)}`);
  const count = (k: string) => all.data?.filter((f) => k === 'all' ? true : k === 'open' ? f.clearance_status !== 'Cleared' : k === 'partial' ? f.is_partial : f.ready_to_clear > 0).length ?? '…';
  const refresh = () => { reload(); all.reload(); };

  usePage('Import — Free issue material', can('shipment:update')
    ? <button className="btn btn-p btn-sm" onClick={() => { setDraft({ ...EMPTY }); setFile({ type: 'Commercial Invoice', f: null }); }}><i className="ti ti-plus" />Add free issue line</button> : null, [can]);

  const save = async () => {
    if (!draft) return;
    const r = await run(() => api.post<FreeIssue>('/free-issues', payload(draft)), (r) => `✓ ${r.fi_number} added`);
    if (!r) return;
    if (file.f) await run(() => attach(r.id, file.type, file.f!), `✓ ${file.type} attached to ${r.fi_number}`);
    setDraft(null); refresh();
  };
  const quickAttach = async (f: File) => {
    if (!attachFor) return;
    const r = await run(() => attach(attachFor.id, attachType, f), `✓ ${attachType} attached to ${attachFor.fi_number}`);
    if (r) { setAttachFor(r); refresh(); }
  };

  return (
    <>
      <Alert tone="a" icon="ti-info-circle">Free issue material is supplied by the customer, so there is no SAP purchase order behind it. Key in each line here, attach its documents, then clear it like any PO shipment.</Alert>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="tabs" style={{ flex: 1 }}>
          {FILTERS.map(([k, l]) => <button key={k} className={`tab ${filter === k ? 'act' : ''}`} onClick={() => setFilter(k)}>{l} ({count(k)})</button>)}
        </div>
        <input className="fi search" placeholder="Search FI, customer, project, invoice, agent" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 14 }} />
      </div>
      <div className="card flush" style={{ overflowX: 'auto' }}>
        {!data ? <Loading error={error} /> : (
          <table className="fi-table">
            <thead><tr><th>FI no. / project</th><th>Customer / ref</th><th>Invoice</th><th>Incoterms</th><th className="num">Qty / PL ref</th><th>Origin → destination</th><th>Agent</th><th>Files</th><th>Shipment</th><th>Clearance</th></tr></thead>
            <tbody>
              {data.map((f) => (
                <tr key={f.id} className="cl" onClick={() => nav(`/free-issues/${f.id}`)}>
                  <td><div className="link">{f.fi_number}</div><div className="small muted">{f.project_code}</div></td>
                  <td className="fi-wrap"><div style={{ fontWeight: 500 }}>{f.customer}</div><div className="small muted">{f.ref ? `Ref ${f.ref}` : 'No ref'}</div></td>
                  <td><div>{f.invoice_ref}</div><div className="small" style={{ fontWeight: 600 }}>{money(f.invoice_amount, f.currency)}</div></td>
                  <td>{f.incoterms ? <Badge c="bn">{f.incoterms}</Badge> : <span className="muted">—</span>}</td>
                  <td className="num"><div>{qty(f)}</div><div className="small muted">{f.pl_ref || 'No PL'}</div></td>
                  <td className="small fi-wrap">{f.origin || '—'} <i className="ti ti-arrow-right muted" /> {f.destination || '—'}</td>
                  <td className="small fi-wrap">{f.agent_name || '—'}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button className="btn btn-sm fi-clip" title="Attach a document to this line" disabled={!can('documents:upload')} onClick={() => { setAttachFor(null); api.get<FreeIssue>(`/free-issues/${f.id}`).then(setAttachFor).catch((e) => toast(e.message, true)); }}>
                      <i className="ti ti-paperclip" />{f.doc_count || ''}
                    </button>
                  </td>
                  <td><ShipBadge s={f.ship_status} />{f.is_partial && <div className="small muted" style={{ marginTop: 3 }}>{f.arrived_count}/{f.consignment_count} consignments arrived</div>}</td>
                  <td><ClearanceCell f={f} /></td>
                </tr>
              ))}
              {data.length === 0 && <tr><td colSpan={10} className="empty">{filter === 'all' && !q ? 'No free issue lines yet. Click "Add free issue line" to key in the first one.' : 'No lines match.'}</td></tr>}
            </tbody>
          </table>
        )}
      </div>

      {draft && (
        <Modal title="Add free issue line" wide onClose={() => setDraft(null)}>
          <LineForm d={draft} set={setDraft} withFile file={file} setFile={setFile} />
          <div className="actions">
            <button className="btn btn-sm" onClick={() => setDraft(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy || !valid(draft)} title={valid(draft) ? '' : 'Fill in the fields marked *'} onClick={save}><i className="ti ti-check" />Add line</button>
          </div>
        </Modal>
      )}

      {attachFor && (
        <Modal title={`Attachments — ${attachFor.fi_number}`} onClose={() => setAttachFor(null)}>
          <div className="small muted" style={{ marginBottom: 10 }}>{attachFor.customer} · invoice {attachFor.invoice_ref} · {qty(attachFor)}</div>
          {(attachFor.documents ?? []).length === 0 ? <div className="empty" style={{ padding: 12 }}>No attachments yet.</div> : (
            <table><tbody>{attachFor.documents!.map((d) => (
              <tr key={d.id}><td>{d.doc_type}</td><td><a href={fileUrl(d.file_id)} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{d.original_name}</a></td><td className="small muted">{fmtDate(d.created_at)}</td></tr>
            ))}</tbody></table>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <select className="fi" style={{ width: 200 }} value={attachType} onChange={(e) => setAttachType(e.target.value)}>{DOC_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
            <label className="btn btn-p btn-sm" style={{ opacity: busy ? 0.6 : 1 }}><i className="ti ti-upload" />{busy ? 'Uploading…' : 'Attach file'}
              <input type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv,.doc,.docx" onChange={(e) => e.target.files?.[0] && quickAttach(e.target.files[0])} />
            </label>
          </div>
          <div className="actions"><button className="btn btn-sm" onClick={() => setAttachFor(null)}>Done</button></div>
        </Modal>
      )}
    </>
  );
}

export function FIDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const { data: f, setData, error } = useApi<FreeIssue>(`/free-issues/${id}`);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [ship, setShip] = useState<{ ship_status: string; bl_awb: string; eta: string } | null>(null);
  const [cons, setCons] = useState<(Partial<Omit<FIConsignment, 'quantity'>> & { quantity?: string | number | null }) | null>(null);
  const { busy, run } = useAction();
  const locked = f?.clearance_status === 'Cleared';

  const convert = async (c?: FIConsignment) => {
    const r = await run(() => api.post<{ id: number; ref: string }>(`/free-issues/${id}/clearance`, c ? { consignment_id: c.id } : {}),
      (r) => `✓ Clearance ${r.ref} created${c ? ` for consignment ${c.seq}` : ''}`);
    if (r) nav(`/clearances/${r.id}`);
  };
  const patchCons = async (c: FIConsignment, body: object, msg: string) => {
    const r = await run(() => api.patch<FreeIssue>(`/free-issues/${id}/consignments/${c.id}`, body), msg);
    if (r) setData(r);
  };
  const saveCons = async () => {
    if (!cons) return;
    const body = { quantity: cons.quantity === '' || cons.quantity == null ? null : Number(cons.quantity), bl_awb: cons.bl_awb ?? '', vessel: cons.vessel ?? '',
      etd: cons.etd?.slice(0, 10) ?? '', eta: cons.eta?.slice(0, 10) ?? '', weight: cons.weight ?? '' };
    const r = await run(() => (cons.id ? api.patch<FreeIssue>(`/free-issues/${id}/consignments/${cons.id}`, body) : api.post<FreeIssue>(`/free-issues/${id}/consignments`, body)),
      cons.id ? '✓ Consignment updated' : '✓ Consignment added');
    if (r) { setData(r); setCons(null); }
  };
  const markArrived = async () => {
    const r = await run(() => api.patch<FreeIssue>(`/free-issues/${id}`, { ship_status: 'Arrived' }), '✓ Marked as arrived');
    if (r) setData(r);
  };

  usePage(f ? `Free issue ${f.fi_number}` : 'Free issue', <>
    {f && !f.is_partial && !f.clearance_id && f.ship_status !== 'Arrived' && can('shipment:update') && <button className="btn btn-sm" disabled={busy} onClick={markArrived}><i className="ti ti-circle-check" />Mark as arrived</button>}
    {f && !f.is_partial && !f.clearance_id && can('clearance:create') && (
      <button className="btn btn-p btn-sm" disabled={busy || f.ship_status !== 'Arrived'} title={f.ship_status === 'Arrived' ? '' : 'Mark the material as arrived first'} onClick={() => convert()}><i className="ti ti-file-check" />Convert to clearance</button>
    )}
    {f?.clearance_id && <button className="btn btn-sm" onClick={() => nav(`/clearances/${f.clearance_id}`)}><i className="ti ti-file-check" />Open clearance {f.clearance_ref}</button>}
  </>, [f, busy]);

  if (!f) return <Loading error={error} />;
  const fields: [string, React.ReactNode][] = [
    ['1. Project number', f.project_code], ['2. Customer name', f.customer], ['3. Invoice ref', f.invoice_ref], ['4. Invoice amount', money(f.invoice_amount, f.currency)],
    ['5. Incoterms', f.incoterms || '—'], ['6. PL ref', f.pl_ref || '—'], ['7. UOM', f.uom], ['8. Quantity', Number(f.quantity).toLocaleString('en-AE', { maximumFractionDigits: 3 })],
    ['9. Origin', f.origin || '—'], ['10. Destination', f.destination || '—'], ['Ref', f.ref || '—'], ['11. Agent name', f.agent_name || '—'],
  ];

  return (
    <>
      <div className="bk" onClick={() => nav('/free-issues')}><i className="ti ti-arrow-left" />Back to free issue lines</div>
      <div className="hdr-card">
        <div><div className="lbl">Free issue no.</div><div className="val" style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent)' }}>{f.fi_number}</div></div>
        <div><div className="lbl">Customer</div><div className="val">{f.customer}</div></div>
        <div><div className="lbl">Shipment</div><div className="val"><ShipBadge s={f.ship_status} /></div></div>
        <div><div className="lbl">Clearance</div><div className="val">{f.clearance_id ? <a className="link" onClick={() => nav(`/clearances/${f.clearance_id}`)}>{f.clearance_ref}</a> : f.clearance_count ? `${f.clearance_count} clearance${f.clearance_count > 1 ? 's' : ''}` : '—'} <StatusBadge s={f.clearance_status} /></div></div>
        {f.clearance_count > 0 && (
          <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
            <div className="small muted" style={{ fontWeight: 600, marginBottom: 5 }}>{f.closed_steps} of {f.total_steps} clearance steps · {money(f.total_cost)}</div>
            <Progress value={pct(f.closed_steps, f.total_steps)} width={200} />
          </div>
        )}
      </div>

      {f.is_partial && f.ready_to_clear > 0 && <Alert tone="w" icon="ti-alert-circle">Consignment{f.ready_to_clear > 1 ? 's' : ''} {(f.consignments ?? []).filter((c) => c.arrived && !c.clearance_id).map((c) => c.seq).join(', ')} arrived and can be converted to clearance below. Each consignment gets its own clearance reference, steps and costs, all rolled up to {f.fi_number}.</Alert>}
      {!f.is_partial && !f.clearance_id && f.ship_status === 'Arrived' && <Alert tone="w" icon="ti-alert-circle">The material has arrived. Convert this line to a clearance to start the import steps (DO payment, MOFA, BOE, duty, port charges, freight).</Alert>}
      {f.clearance_status === 'Cleared' && <Alert tone="s" icon="ti-lock">Cleared and costs posted to {f.project_code}. This line is locked.</Alert>}

      <div className="section-title first">
        Line details
        {!locked && can('shipment:update') && <button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setEdit(toDraft(f))}><i className="ti ti-pencil" />Edit line</button>}
      </div>
      <div className="dg fi-dg">
        {fields.map(([l, v]) => <div className="df" key={l}><div className="dl">{l}</div><div className="dv">{v}</div></div>)}
      </div>
      {f.notes && <div className="card small" style={{ whiteSpace: 'pre-wrap' }}><b>Notes:</b> {f.notes}</div>}

      {f.is_partial ? (
        <>
          <div className="section-title"><i className="ti ti-git-branch" /> Consignments: {f.arrived_count}/{f.consignment_count} arrived · {Number(f.consigned_qty).toLocaleString('en-AE')} of {qty(f)} allocated</div>
          {(f.consignments ?? []).map((c) => (
            <div className="seg" key={c.id}>
              <div className={`sn ${c.arrived ? 'done' : ''}`}>{c.seq}</div>
              <div style={{ flex: 1 }}>
                <div className="row" style={{ marginBottom: 5 }}>
                  <span style={{ fontWeight: 600, fontSize: 12 }}>Consignment {c.seq}{c.quantity != null && ` · ${Number(c.quantity).toLocaleString('en-AE')} ${f.uom}`}</span>
                  {c.arrived ? <Badge c="bs" icon="ti-circle-check">Arrived</Badge> : <Badge c="bw" icon="ti-ship">In transit</Badge>}
                  {c.clearance_id
                    ? <Link to={`/clearances/${c.clearance_id}`}><Badge c={c.clearance_status === 'Cleared' ? 'bs' : 'ba'} icon="ti-file-check">{c.clearance_ref} · {c.clearance_status}</Badge></Link>
                    : c.arrived && <Badge c="bn">Clearance not started</Badge>}
                </div>
                <div className="seg-meta">
                  <span><strong>BL/AWB:</strong> {c.bl_awb || '—'}</span><span><strong>Vessel / flight:</strong> {c.vessel || '—'}</span>
                  <span><strong>ETD:</strong> {fmtDate(c.etd)}</span><span><strong>ETA:</strong> {fmtDate(c.eta)}</span><span><strong>Weight:</strong> {c.weight || '—'}</span>
                  {c.arrived && <span><strong>Arrived:</strong> {fmtDate(c.arrived_at)}</span>}
                </div>
              </div>
              <div className="row">
                {c.arrived && !c.clearance_id && can('clearance:create') && (
                  <button className="btn btn-p btn-sm" disabled={busy} onClick={() => convert(c)}><i className="ti ti-file-check" />Convert to clearance</button>
                )}
                {can('shipment:update') && c.clearance_status !== 'Cleared' && <button className="btn btn-sm" onClick={() => setCons({ ...c })} title="Edit consignment"><i className="ti ti-pencil" /></button>}
                {can('shipment:update') && (c.arrived
                  ? !c.clearance_id && <button className="btn btn-sm" disabled={busy} onClick={() => patchCons(c, { arrived: false }, 'Consignment set back to in transit')}>Undo</button>
                  : <button className="btn btn-s btn-sm" disabled={busy} onClick={() => patchCons(c, { arrived: true }, `✓ Consignment ${c.seq} marked as arrived`)}><i className="ti ti-check" />Mark arrived</button>)}
              </div>
            </div>
          ))}
          {!locked && can('shipment:update') && <button className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => setCons({})}><i className="ti ti-plus" />Add consignment</button>}
        </>
      ) : (
        <>
          <div className="section-title">
            Shipment
            {!locked && can('shipment:update') && (
              <span className="row" style={{ marginLeft: 'auto' }}>
                <button className="btn btn-sm" onClick={() => setShip({ ship_status: f.ship_status, bl_awb: f.bl_awb, eta: f.eta?.slice(0, 10) ?? '' })}><i className="ti ti-pencil" />Edit shipment</button>
                {!f.clearance_id && <button className="btn btn-sm" onClick={() => setCons({ quantity: f.quantity, bl_awb: f.bl_awb, eta: f.eta })} title="Ship this line in more than one lot"><i className="ti ti-git-branch" />Add consignment</button>}
              </span>
            )}
          </div>
          <div className="dg">
            <div className="df"><div className="dl">Status</div><div className="dv"><ShipBadge s={f.ship_status} /></div></div>
            <div className="df"><div className="dl">BL / AWB</div><div className="dv">{f.bl_awb || '—'}</div></div>
            <div className="df"><div className="dl">ETA</div><div className="dv">{fmtDate(f.eta)} {f.ship_status !== 'Arrived' && f.eta && <DaysLeft d={f.days_to_eta} />}</div></div>
            <div className="df"><div className="dl">Arrived</div><div className="dv">{fmtDate(f.arrived_at)}</div></div>
          </div>
        </>
      )}

      {(f.clearances?.length ?? 0) > 0 && (
        <>
          <div className="section-title"><i className="ti ti-file-check" /> Clearances for {f.fi_number}</div>
          <div className="card flush" style={{ marginBottom: 0 }}>
            <table>
              <thead><tr><th>Clearance ref</th><th>Covers</th><th>Officer</th><th>Opened</th><th>Steps</th><th>Next step</th><th className="num">Cost</th><th>Status</th></tr></thead>
              <tbody>
                {f.clearances!.map((c) => (
                  <tr key={c.id} className="cl" onClick={() => nav(`/clearances/${c.id}`)}>
                    <td className="link">{c.ref}</td>
                    <td>{c.consignment_seq ? `Consignment ${c.consignment_seq}${c.bl_awb ? ` · ${c.bl_awb}` : ''}` : 'Whole line'}</td>
                    <td>{c.assigned_to_name ?? '—'}</td>
                    <td>{fmtDate(c.created_at)}</td>
                    <td><div className="row"><Progress value={pct(c.closed_steps, c.total_steps)} width={70} /><span className="small muted">{c.closed_steps}/{c.total_steps}</span></div></td>
                    <td className="small">{c.status === 'Cleared' ? <span className="muted">Done</span> : c.next_activity ?? 'Mark as cleared'}</td>
                    <td className="num" style={{ fontWeight: 600 }}>{money(c.total_cost)}</td>
                    <td><StatusBadge s={c.status} /></td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={6} style={{ fontWeight: 700 }}>Total clearance cost for {f.fi_number}</td>
                  <td className="num" style={{ fontWeight: 700, color: 'var(--accent)' }}>{money(f.total_cost)}</td>
                  <td><StatusBadge s={f.clearance_status} /></td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="section-title">Attachments ({f.documents?.length ?? 0})</div>
      <Documents<FreeIssue> owner={`/free-issues/${f.id}`} required={['Commercial Invoice', 'Packing List', 'Bill of Lading / AWB']} docs={f.documents ?? []} canUpload={can('documents:upload') && !locked} onChange={setData} />
      <div className="small muted" style={{ marginTop: 6 }}>Keyed in by {f.created_by_name ?? '—'} on {fmtDate(f.created_at)}.</div>

      {edit && (
        <Modal title={`Edit ${f.fi_number}`} wide onClose={() => setEdit(null)}>
          <LineForm d={edit} set={setEdit} />
          <div className="actions">
            <button className="btn btn-sm" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy || !valid(edit)} onClick={async () => {
              const r = await run(() => api.patch<FreeIssue>(`/free-issues/${id}`, payload(edit)), '✓ Line saved');
              if (r) { setData(r); setEdit(null); }
            }}>Save</button>
          </div>
        </Modal>
      )}
      {cons && (
        <Modal title={cons.id ? `Edit consignment ${cons.seq}` : f.is_partial ? `Add consignment ${(f.consignment_count ?? 0) + 1}` : 'Add consignment 1'} onClose={() => setCons(null)}>
          {!f.is_partial && <Alert tone="p" icon="ti-git-branch">This turns {f.fi_number} into a shipment in consignments. Each consignment is marked arrived and cleared on its own, and everything rolls up to {f.fi_number}.</Alert>}
          <div className="fg2">
            <Field label={`Quantity (${f.uom})`}><input className="fi" type="number" min={0} step="any" value={cons.quantity ?? ''} onChange={(e) => setCons({ ...cons, quantity: e.target.value })} /></Field>
            <Field label="BL / AWB"><input className="fi" value={cons.bl_awb ?? ''} onChange={(e) => setCons({ ...cons, bl_awb: e.target.value })} /></Field>
            <Field label="Vessel / flight"><input className="fi" value={cons.vessel ?? ''} onChange={(e) => setCons({ ...cons, vessel: e.target.value })} /></Field>
            <Field label="Weight"><input className="fi" value={cons.weight ?? ''} placeholder="e.g. 4,200 kg" onChange={(e) => setCons({ ...cons, weight: e.target.value })} /></Field>
            <Field label="ETD"><input className="fi" type="date" value={cons.etd?.slice(0, 10) ?? ''} onChange={(e) => setCons({ ...cons, etd: e.target.value })} /></Field>
            <Field label="ETA"><input className="fi" type="date" value={cons.eta?.slice(0, 10) ?? ''} onChange={(e) => setCons({ ...cons, eta: e.target.value })} /></Field>
          </div>
          <div className="small muted" style={{ marginTop: 8 }}>Line quantity {qty(f)} · already allocated {Number(f.consigned_qty).toLocaleString('en-AE')} {f.uom}</div>
          <div className="actions">
            {cons.id && !cons.clearance_id && <button className="btn btn-sm" style={{ marginRight: 'auto' }} disabled={busy} onClick={async () => {
              const r = await run(() => api.del<FreeIssue>(`/free-issues/${id}/consignments/${cons.id}`), 'Consignment removed'); if (r) { setData(r); setCons(null); }
            }}><i className="ti ti-trash" />Remove</button>}
            <button className="btn btn-sm" onClick={() => setCons(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy} onClick={saveCons}>Save</button>
          </div>
        </Modal>
      )}
      {ship && (
        <Modal title="Edit shipment" onClose={() => setShip(null)}>
          <div className="fg2">
            <Field label="Status"><select className="fi" value={ship.ship_status} disabled={!!f.clearance_id} onChange={(e) => setShip({ ...ship, ship_status: e.target.value })}>{['Pending', 'In Transit', 'Arrived'].map((s) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="BL / AWB"><input className="fi" value={ship.bl_awb} onChange={(e) => setShip({ ...ship, bl_awb: e.target.value })} /></Field>
            <Field label="ETA"><input className="fi" type="date" value={ship.eta} onChange={(e) => setShip({ ...ship, eta: e.target.value })} /></Field>
          </div>
          <div className="actions">
            <button className="btn btn-sm" onClick={() => setShip(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy} onClick={async () => {
              const r = await run(() => api.patch<FreeIssue>(`/free-issues/${id}`, ship), '✓ Shipment saved');
              if (r) { setData(r); setShip(null); }
            }}>Save</button>
          </div>
        </Modal>
      )}
    </>
  );
}
