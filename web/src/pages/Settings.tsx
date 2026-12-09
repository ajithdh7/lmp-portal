import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Alert, Badge, Field, Loading, Modal, useAction, useApi, usePage } from '../components/ui';
import type { ExportRule, Forwarder, IncotermRule, PaymentAccount, TaxCode } from '../types';

interface User { id: number; name: string; email: string; role: string; active: boolean }
interface Template { id: number; kind: 'IMPORT' | 'EXPORT'; seq: number; name: string; payment_account_id: number | null; account_name: string | null }

const ROLES: Record<string, [string, string]> = {
  admin: ['Admin', 'bd'], customs: ['Customs Officer', 'ba'], logistics: ['Logistics Officer', 'bw'], finance: ['Finance', 'bn'],
};

export function Settings() {
  usePage('Settings');
  const { can } = useAuth();
  const admin = can('settings:manage');
  const tabs = [admin && 'Team / users', 'Tax code mappings', 'Incoterm routing', 'Freight forwarders', 'Payment accounts', 'Activity steps', 'My account'].filter(Boolean) as string[];
  const [tab, setTab] = useState(tabs[0]);

  return (
    <>
      <div className="tabs">{tabs.map((t) => <button key={t} className={`tab ${tab === t ? 'act' : ''}`} onClick={() => setTab(t)}>{t}</button>)}</div>
      {!admin && tab !== 'My account' && <Alert tone="a" icon="ti-lock">Only Admins can change settings. You can view them here.</Alert>}
      {tab === 'Team / users' && <Users />}
      {tab === 'Tax code mappings' && <TaxCodes admin={admin} />}
      {tab === 'Incoterm routing' && <Incoterms />}
      {tab === 'Freight forwarders' && <Forwarders admin={admin} />}
      {tab === 'Payment accounts' && <Accounts admin={admin} />}
      {tab === 'Activity steps' && <Steps admin={admin} />}
      {tab === 'My account' && <MyAccount />}
    </>
  );
}

function Users() {
  const { me } = useAuth();
  const { data, error, reload } = useApi<User[]>('/settings/users');
  const [edit, setEdit] = useState<(Partial<User> & { password?: string }) | null>(null);
  const { busy, run } = useAction();
  if (!data) return <Loading error={error} />;

  const save = async () => {
    if (!edit) return;
    const body = { name: edit.name, role: edit.role, active: edit.active, ...(edit.password ? { password: edit.password } : {}) };
    const r = await run(() => (edit.id ? api.patch(`/settings/users/${edit.id}`, body) : api.post('/settings/users', { ...body, email: edit.email })), '✓ User saved');
    if (r) { setEdit(null); reload(); }
  };

  return (
    <div className="card">
      <div className="ch"><div className="ct">Fabtech Engineering — team</div><button className="btn btn-p btn-sm" onClick={() => setEdit({ role: 'logistics', active: true })}>+ Add user</button></div>
      <table>
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th /></tr></thead>
        <tbody>
          {data.map((u) => (
            <tr key={u.id}>
              <td><div className="row"><div className="av" style={{ background: '#eff6ff', color: 'var(--accent)' }}>{u.name.slice(0, 2).toUpperCase()}</div><strong>{u.name}</strong></div></td>
              <td className="muted">{u.email}</td>
              <td><Badge c={ROLES[u.role][1]}>{ROLES[u.role][0]}</Badge></td>
              <td>{u.active ? <Badge c="bs" icon="ti-circle-check">Active</Badge> : <Badge c="bn">Disabled</Badge>}</td>
              <td className="num"><button className="btn btn-sm" onClick={() => setEdit(u)}>Edit</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? `Edit ${edit.name}` : 'Add user'} onClose={() => setEdit(null)}>
          <div className="fg2">
            <Field label="Name"><input className="fi" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Email"><input className="fi" type="email" disabled={!!edit.id} value={edit.email ?? ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field>
            <Field label="Role">
              <select className="fi" value={edit.role} disabled={edit.id === me?.id} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>
                {Object.entries(ROLES).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
            <Field label={edit.id ? 'Reset password (optional)' : 'Password'}><input className="fi" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={edit.password ?? ''} onChange={(e) => setEdit({ ...edit, password: e.target.value })} /></Field>
            {edit.id && edit.id !== me?.id && (
              <label className="row small"><input type="checkbox" checked={!!edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Account active</label>
            )}
          </div>
          <div className="actions"><button className="btn btn-sm" onClick={() => setEdit(null)}>Cancel</button><button className="btn btn-p btn-sm" disabled={busy} onClick={save}>Save</button></div>
        </Modal>
      )}
    </div>
  );
}

function TaxCodes({ admin }: { admin: boolean }) {
  const { data, error, reload } = useApi<TaxCode[]>('/settings/tax-codes');
  const [edit, setEdit] = useState<Partial<TaxCode> & { isNew?: boolean } | null>(null);
  const { busy, run } = useAction();
  if (!data) return <Loading error={error} />;
  const queue = { IMPORT: 'Import PO queue', EXPORT: 'Export SO queue', LOCAL: 'Excluded' };
  return (
    <div className="card">
      <div className="ch"><div className="ct">Tax code mappings</div>{admin && <button className="btn btn-p btn-sm" onClick={() => setEdit({ classification: 'IMPORT', isNew: true })}>+ Add mapping</button>}</div>
      <table>
        <thead><tr><th>Tax code</th><th>Description</th><th>Classification</th><th>Auto-queue</th><th /></tr></thead>
        <tbody>
          {data.map((t) => (
            <tr key={t.code}>
              <td style={{ fontWeight: 700 }}>{t.code}</td><td>{t.description}</td>
              <td><Badge c={t.classification === 'IMPORT' ? 'ba' : t.classification === 'EXPORT' ? 'bs' : 'bn'}>{t.classification}</Badge></td>
              <td>{queue[t.classification]}</td>
              <td className="num">{admin && <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn btn-sm" onClick={() => setEdit(t)}>Edit</button>
                <button className="btn btn-sm btn-d" disabled={busy} onClick={async () => { if (confirm(`Remove tax code ${t.code}?`)) { await run(() => api.del(`/settings/tax-codes/${t.code}`), 'Mapping removed'); reload(); } }}>Remove</button>
              </div>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.isNew ? 'Add tax code mapping' : `Edit ${edit.code}`} onClose={() => setEdit(null)}>
          <div className="fg2">
            <Field label="SAP tax code"><input className="fi" disabled={!edit.isNew} value={edit.code ?? ''} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Classification">
              <select className="fi" value={edit.classification} onChange={(e) => setEdit({ ...edit, classification: e.target.value as TaxCode['classification'] })}>
                <option value="IMPORT">IMPORT</option><option value="EXPORT">EXPORT</option><option value="LOCAL">LOCAL (excluded)</option>
              </select>
            </Field>
            <div style={{ gridColumn: '1 / -1' }}><Field label="Description"><input className="fi" value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field></div>
          </div>
          <div className="actions"><button className="btn btn-sm" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy || !edit.code} onClick={async () => { const r = await run(() => api.put(`/settings/tax-codes/${encodeURIComponent(edit.code!)}`, edit), '✓ Mapping saved'); if (r) { setEdit(null); reload(); } }}>Save</button></div>
        </Modal>
      )}
    </div>
  );
}

function Accounts({ admin }: { admin: boolean }) {
  const { data, error, reload } = useApi<PaymentAccount[]>('/settings/payment-accounts');
  const tpl = useApi<Template[]>('/settings/activity-templates').data ?? [];
  const [edit, setEdit] = useState<Partial<PaymentAccount> | null>(null);
  const { busy, run } = useAction();
  if (!data) return <Loading error={error} />;
  return (
    <div className="card">
      <div className="ch"><div className="ct">Payment accounts</div>{admin && <button className="btn btn-p btn-sm" onClick={() => setEdit({ direction: 'BOTH', active: true })}>+ Add account</button>}</div>
      <table>
        <thead><tr><th>Account name</th><th>Type</th><th>Used for</th><th>Direction</th><th>Status</th><th /></tr></thead>
        <tbody>
          {data.map((a) => (
            <tr key={a.id}>
              <td style={{ fontWeight: 600 }}>{a.name}</td><td className="muted">{a.type}</td>
              <td className="muted small">{tpl.filter((t) => t.payment_account_id === a.id).map((t) => t.name).filter((v, i, arr) => arr.indexOf(v) === i).join(', ') || '—'}</td>
              <td><Badge c="bn">{a.direction}</Badge></td>
              <td>{a.active ? <Badge c="bs">Active</Badge> : <Badge c="bn">Inactive</Badge>}</td>
              <td className="num">{admin && <button className="btn btn-sm" onClick={() => setEdit(a)}>Edit</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? `Edit ${edit.name}` : 'Add payment account'} onClose={() => setEdit(null)}>
          <div className="fg2">
            <Field label="Account name"><input className="fi" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Type"><input className="fi" value={edit.type ?? ''} placeholder="e.g. Corporate Card" onChange={(e) => setEdit({ ...edit, type: e.target.value })} /></Field>
            <Field label="Direction">
              <select className="fi" value={edit.direction} onChange={(e) => setEdit({ ...edit, direction: e.target.value as PaymentAccount['direction'] })}>
                <option>BOTH</option><option>IMPORT</option><option>EXPORT</option>
              </select>
            </Field>
            <label className="row small" style={{ alignSelf: 'end' }}><input type="checkbox" checked={!!edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Active</label>
          </div>
          <div className="actions"><button className="btn btn-sm" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn btn-p btn-sm" disabled={busy || !edit.name} onClick={async () => {
              const body = { name: edit.name, type: edit.type ?? '', direction: edit.direction, active: edit.active };
              const r = await run(() => (edit.id ? api.patch(`/settings/payment-accounts/${edit.id}`, body) : api.post('/settings/payment-accounts', body)), '✓ Account saved');
              if (r) { setEdit(null); reload(); }
            }}>Save</button></div>
        </Modal>
      )}
    </div>
  );
}

function Steps({ admin }: { admin: boolean }) {
  const { data, error, reload } = useApi<Template[]>('/settings/activity-templates');
  const accounts = useApi<PaymentAccount[]>('/settings/payment-accounts').data ?? [];
  const { run } = useAction();
  if (!data) return <Loading error={error} />;
  return (
    <div className="grid2">
      {(['IMPORT', 'EXPORT'] as const).map((kind) => (
        <div className="card" key={kind}>
          <div className="ct" style={{ marginBottom: 6 }}>{kind === 'IMPORT' ? 'Import clearance steps' : 'Export steps'}</div>
          <p className="muted small" style={{ marginBottom: 10 }}>New {kind === 'IMPORT' ? 'clearances' : 'export activity lists'} start with these steps and default payment accounts. Existing records keep their steps.</p>
          <table>
            <thead><tr><th>#</th><th>Step</th><th>Default account</th></tr></thead>
            <tbody>
              {data.filter((t) => t.kind === kind).map((t) => (
                <tr key={t.id}>
                  <td>{t.seq}</td>
                  <td>{admin ? <input className="fi" defaultValue={t.name} onBlur={async (e) => { if (e.target.value !== t.name) { await run(() => api.patch(`/settings/activity-templates/${t.id}`, { name: e.target.value, payment_account_id: t.payment_account_id }), 'Step renamed'); reload(); } }} /> : t.name}</td>
                  <td>{admin ? (
                    <select className="fi" value={t.payment_account_id ?? ''} onChange={async (e) => { await run(() => api.patch(`/settings/activity-templates/${t.id}`, { name: t.name, payment_account_id: e.target.value ? Number(e.target.value) : null }), 'Default account updated'); reload(); }}>
                      <option value="">None</option>
                      {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  ) : t.account_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

function MyAccount() {
  const { me } = useAuth();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const { busy, run } = useAction();
  return (
    <div className="card" style={{ maxWidth: 520 }}>
      <div className="ct" style={{ marginBottom: 4 }}>{me?.name}</div>
      <p className="muted small" style={{ marginBottom: 14 }}>{me?.email} · {me?.roleLabel}</p>
      <form onSubmit={async (e) => { e.preventDefault(); const r = await run(() => api.post('/auth/change-password', { currentPassword: cur, newPassword: next }), '✓ Password changed'); if (r) { setCur(''); setNext(''); } }}>
        <div className="fg2">
          <Field label="Current password"><input className="fi" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
          <Field label="New password"><input className="fi" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        </div>
        <button className="btn btn-p btn-sm" style={{ marginTop: 12 }} disabled={busy || !cur || next.length < 8}>Change password</button>
      </form>
    </div>
  );
}

function Incoterms() {
  const { data, error } = useApi<IncotermRule[]>('/settings/incoterms');
  const ex = useApi<{ rules: ExportRule[]; preship_days: number }>('/settings/export-incoterms');
  if (!data) return <Loading error={error} />;
  return (
    <>
    <div className="section-title first"><i className="ti ti-download" /> Import (PO): Fabtech as buyer</div>
    <div className="card flush">
      <table>
        <thead><tr><th>Incoterm</th><th>Freight</th><th>Insurance</th><th>LMP action required</th><th>Triggered by</th><th>Workflow</th></tr></thead>
        <tbody>
          {data.map((r) => (
            <tr key={r.label}>
              <td style={{ fontWeight: 600 }}>{r.label}</td><td>{r.freight}</td><td>{r.insurance}</td><td>{r.action}</td><td>{r.trigger}</td>
              <td>{r.workflow === 'booking' ? <Badge c="bd" icon="ti-truck-delivery">Forwarder booking</Badge> : <Badge c="ba" icon="ti-mail-forward">Supplier notification</Badge>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="small muted" style={{ padding: '10px 16px' }}>The Incoterm on each PO comes from the SAP B1 upload. LMP reads it and shows the Logistics Officer the matching follow-up on the PO.</div>
    </div>
    <div className="section-title"><i className="ti ti-upload" /> Export (SO): Fabtech as seller</div>
    <div className="card flush">
      {!ex.data ? <Loading error={ex.error} /> : (
        <table>
          <thead><tr><th>Incoterm</th><th>Main freight</th><th>Export clearance</th><th>Insurance</th><th>Import clearance</th><th>LMP action required</th><th>Workflow</th></tr></thead>
          <tbody>
            {ex.data.rules.map((r) => (
              <tr key={r.label}>
                <td style={{ fontWeight: 600 }}>{r.label}</td><td>{r.freight}</td><td>{r.export_clearance}</td><td>{r.insurance}</td><td>{r.import_clearance}</td><td>{r.action}</td>
                <td>{r.workflow === 'booking'
                  ? <Badge c="bd" icon="ti-ship">{r.insurance_required ? 'Booking + insurance' : r.seller_import_clearance ? 'Booking + dest. clearance' : 'Forwarder booking'}</Badge>
                  : <Badge c="ba" icon="ti-mail-forward">{r.codes.includes('EXW') ? 'Customer collection link' : 'Customer booking link'}</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="small muted" style={{ padding: '10px 16px' }}>The Incoterm on each SO comes from the SAP B1 upload. LMP alerts the Logistics Officer {ex.data?.preship_days ?? 3} days before the cargo cut-off (or ETD / ship date) to file the export declaration and prepare the documents.</div>
    </div>
    </>
  );
}

function Forwarders({ admin }: { admin: boolean }) {
  const { data, error, reload } = useApi<Forwarder[]>('/settings/forwarders');
  const [edit, setEdit] = useState<Partial<Forwarder> | null>(null);
  const { busy, run } = useAction();
  if (!data) return <Loading error={error} />;
  const save = async () => {
    if (!edit) return;
    const body = { name: edit.name ?? '', contact_name: edit.contact_name ?? '', email: edit.email ?? '', phone: edit.phone ?? '', modes: edit.modes ?? 'Sea, Air', active: edit.active ?? true };
    const r = await run(() => (edit.id ? api.patch(`/settings/forwarders/${edit.id}`, body) : api.post('/settings/forwarders', body)), '✓ Forwarder saved');
    if (r) { setEdit(null); reload(); }
  };
  return (
    <div className="card">
      <div className="ch"><div className="ct">Approved freight forwarder registry</div>{admin && <button className="btn btn-p btn-sm" onClick={() => setEdit({ active: true, modes: 'Sea, Air' })}>+ Add forwarder</button>}</div>
      <table>
        <thead><tr><th>Name</th><th>Contact</th><th>Email</th><th>Phone</th><th>Modes</th><th>Status</th><th /></tr></thead>
        <tbody>
          {data.map((f) => (
            <tr key={f.id}>
              <td style={{ fontWeight: 600 }}>{f.name}</td><td>{f.contact_name || '—'}</td><td className="muted">{f.email || '—'}</td><td>{f.phone || '—'}</td><td>{f.modes}</td>
              <td>{f.active ? <Badge c="bs" icon="ti-circle-check">Approved</Badge> : <Badge c="bn">Inactive</Badge>}</td>
              <td className="num">{admin && <button className="btn btn-sm" onClick={() => setEdit(f)}>Edit</button>}</td>
            </tr>
          ))}
          {data.length === 0 && <tr><td colSpan={7} className="empty">No forwarders yet.</td></tr>}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? `Edit ${edit.name}` : 'Add freight forwarder'} onClose={() => setEdit(null)}>
          <div className="fg2">
            <Field label="Company name"><input className="fi" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Contact person"><input className="fi" value={edit.contact_name ?? ''} onChange={(e) => setEdit({ ...edit, contact_name: e.target.value })} /></Field>
            <Field label="Email"><input className="fi" type="email" value={edit.email ?? ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field>
            <Field label="Phone"><input className="fi" value={edit.phone ?? ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
            <Field label="Modes"><input className="fi" value={edit.modes ?? ''} placeholder="Sea, Air, Road" onChange={(e) => setEdit({ ...edit, modes: e.target.value })} /></Field>
            <label className="row small"><input type="checkbox" checked={edit.active ?? true} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Approved (available for bookings)</label>
          </div>
          <div className="actions"><button className="btn btn-sm" onClick={() => setEdit(null)}>Cancel</button><button className="btn btn-p btn-sm" disabled={busy} onClick={save}>Save</button></div>
        </Modal>
      )}
    </div>
  );
}
