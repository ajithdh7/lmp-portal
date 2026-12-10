import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { fmtDate, fmtDateTime, Loading, useApi, usePage } from '../components/ui';

type Mix = { name: string; seq: number; done: number; na: number; pending: number };
type Bar = { label: string; value: number };
interface Pending { type: string; owner: string; ref: string; link: string; party: string; project: string | null; stage: string; detail: string; age: number | null; due?: number | null; priority: 'High' | 'Medium' | 'Low' }
interface Overview {
  filters: { project: string; officer?: number; period: string; trade: string; from: string; periods: Record<string, string>; projects: string[]; officers: { id: number; name: string }[] };
  vitals: { open_pos: number; partial_pos: number; in_transit: number; arriving_14d: number; clearances_in_progress: number; cleared_period: number; cleared_prev: number; open_sos: number; sos_due_7d: number; open_fi: number; fi_ready: number; cost_period: number; cost_prev: number; pending: number; pending_high: number };
  import: { show: boolean; pipeline: { stage: string; count: number }[]; incoterms: { code: string; count: number }[]; arrivals: { id: number; po_number: string; vendor: string; seq: number | null; eta: string; vessel: string; bl_awb: string }[];
    followup: Record<'freight_to_arrange' | 'quotes_out' | 'quotes_in' | 'awaiting_forwarder' | 'supplier_link' | 'awaiting_supplier' | 'supplier_review' | 'prefiling', number> };
  clearance: { show: boolean; in_progress: { id: number; ref: string; po_number: string; vendor: string; seq: number | null; total: number; done: number; cost: number; next_activity: string | null; created_at: string }[]; activity_mix: Mix[]; avg_days: number | null; avg_days_prev: number | null; cleared_period: number; ready: number };
  export: { show: boolean; status: { status: string; count: number }[]; due: { id: number; so_number: string; customer: string; destination: string; ship_date: string; days_left: number; done: number; total: number }[]; activity_mix: Mix[]; value_open: number;
    followup?: Record<'freight_to_book' | 'quotes_out' | 'quotes_in' | 'awaiting_forwarder' | 'insurance' | 'customer_link' | 'awaiting_customer' | 'customer_review' | 'booked' | 'preship', number> };
  free_issue: { show: boolean; lines: number; open: number; partial: number; pipeline: { stage: string; count: number }[]; consignments: { total: number; arrived: number }; ready: number; in_clearance: number;
    cleared_period: number; avg_days: number | null; avg_days_prev: number | null; missing_docs: number; value_open: { currency: string; amount: number }[]; by_customer: Bar[]; by_agent: Bar[]; cost_by_customer: Bar[];
    avg_cost_cleared: number | null; cost_ratio: number | null; active: { id: number; ref: string; po_number: string; vendor: string; seq: number | null; total: number; done: number; cost: number; next_activity: string | null; created_at: string }[] };
  costs: { period: number; prev: number; import: number; free_issue: number; export: number; lines: number; byProject: Bar[]; byAccount: Bar[]; byActivity: Bar[]; trend: { label: string; import: number; free_issue: number; export: number }[] };
  pending: Pending[];
  notifications: { unread: number; items: { id: number; title: string; body: string; link: string | null; created_at: string; read_at: string | null }[] };
}

const SKINS = [
  { id: 'steel', label: 'Steel grey', sw: '#D9E1EA' },
  { id: 'navy', label: 'Fabtech navy', sw: '#1F3864' },
  { id: 'midnight', label: 'Midnight', sw: '#0B1322' },
  { id: 'ice', label: 'Ice white', sw: '#F4F7FA' },
  { id: 'sand', label: 'Desert sand', sw: '#EAE3D6' },
];
const k = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : n.toLocaleString('en-AE', { maximumFractionDigits: 0 });
const aed = (n: number) => `AED ${k(n)}`;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const store = (key: string, fallback: string) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } };

function Delta({ now, prev, invert, unit = '' }: { now: number; prev: number; invert?: boolean; unit?: string }) {
  if (!prev && !now) return <span className="dx-muted">no change</span>;
  if (!prev) return <span className="dx-muted">new this period</span>;
  const d = now - prev, up = d > 0, good = invert ? !up : up;
  return <span style={{ color: d === 0 ? 'inherit' : good ? 'var(--good)' : 'var(--bad)' }}>{up ? '▲' : d < 0 ? '▼' : '•'} {unit === '%' ? `${Math.abs(pct(d, prev))}%` : Math.abs(d).toLocaleString()} vs previous</span>;
}

function Card({ span, title, link, extra, children }: { span: 2 | 3 | 4 | 5 | 6; title: string; link?: [string, string]; extra?: ReactNode; children: ReactNode }) {
  const nav = useNavigate();
  return (
    <div className={`dx-c s${span}`}>
      <div className="dx-ct"><h3>{title}</h3>{extra}{link && <a onClick={() => nav(link[1])}>{link[0]} →</a>}</div>
      {children}
    </div>
  );
}
function Band({ acc, title, q, big, bl, children, label }: { acc: string; title: ReactNode; q: string; big: ReactNode; bl: string; children: ReactNode; label: string }) {
  return (
    <section className="dx-band" style={{ '--acc': acc } as CSSProperties} aria-label={label}>
      <div className="dx-label"><div><h2>{title}</h2><div className="q">{q}</div></div><div><div className="big">{big}</div><div className="bl">{bl}</div></div></div>
      <div className="dx-cards">{children}</div>
    </section>
  );
}
const Tile = ({ v, l, c, onClick }: { v: ReactNode; l: string; c?: string; onClick?: () => void }) => (
  <div className={`dx-tile${onClick ? ' click' : ''}`} onClick={onClick}><div className="v" style={{ color: c }}>{v}</div><div className="l">{l}</div></div>
);
function Bars({ rows, color = 'var(--acc)', fmt = k }: { rows: Bar[]; color?: string; fmt?: (n: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <div className="dx-empty">Nothing posted in this period.</div>;
  return <div style={{ display: 'grid', gap: 8 }}>{rows.map((r) => (
    <div key={r.label} className="dx-barrow"><span title={r.label}>{r.label}</span><div className="dx-track"><i style={{ width: `${(r.value / max) * 100}%`, background: color }} /></div><span className="num">{fmt(r.value)}</span></div>
  ))}</div>;
}
function MixBars({ rows }: { rows: Mix[] }) {
  if (!rows.length) return <div className="dx-empty">No open activities.</div>;
  return <div style={{ display: 'grid', gap: 7 }}>{rows.map((r) => {
    const t = r.done + r.na + r.pending || 1;
    return (
      <div key={r.name} className="dx-barrow" style={{ gridTemplateColumns: '130px minmax(0,1fr) 54px' }}>
        <span title={r.name}>{r.name}</span>
        <div className="dx-stack sm"><span style={{ width: `${(r.done / t) * 100}%`, background: 'var(--acc)' }} /><span style={{ width: `${(r.na / t) * 100}%`, background: 'var(--neutral)' }} /><span style={{ width: `${(r.pending / t) * 100}%`, background: 'var(--warnSoft)', boxShadow: 'inset 0 0 0 1px var(--warn)' }} /></div>
        <span className="num">{r.pending ? <b style={{ color: 'var(--warn)' }}>{r.pending} open</b> : '✓'}</span>
      </div>
    );
  })}</div>;
}
function Trend({ rows }: { rows: Overview['costs']['trend'] }) {
  const W = 400, H = 150, L = 38, B = 20, T = 8, max = Math.max(1, ...rows.map((r) => r.import + r.free_issue + r.export)) * 1.1, bw = (W - L - 6) / rows.length;
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Monthly logistics cost: import, free issue and export">
      {[0, 0.5, 1].map((f) => <g key={f}><line x1={L} x2={W - 6} y1={y(max * f / 1.1)} y2={y(max * f / 1.1)} stroke="var(--grid)" /><text x={L - 5} y={y(max * f / 1.1) + 3.5} textAnchor="end" fontSize="9.5">{k(max * f / 1.1)}</text></g>)}
      {rows.map((r, i) => {
        const x0 = L + i * bw + bw * 0.22, w = bw * 0.56;
        return (
          <g key={r.label}>
            <rect x={x0} y={y(r.import)} width={w} height={y(0) - y(r.import)} rx="2" fill="var(--plan)"><title>{`${r.label}: import AED ${r.import.toLocaleString()}`}</title></rect>
            <rect x={x0} y={y(r.import + r.free_issue)} width={w} height={y(r.import) - y(r.import + r.free_issue)} rx="2" fill="var(--fi)"><title>{`${r.label}: free issue AED ${r.free_issue.toLocaleString()}`}</title></rect>
            <rect x={x0} y={y(r.import + r.free_issue + r.export)} width={w} height={y(r.import + r.free_issue) - y(r.import + r.free_issue + r.export)} rx="2" fill="var(--eff)"><title>{`${r.label}: export AED ${r.export.toLocaleString()}`}</title></rect>
            <text x={x0 + w / 2} y={H - 6} textAnchor="middle" fontSize="9.5">{r.label}</text>
          </g>
        );
      })}
    </svg>
  );
}
function Ring({ value, label, sub }: { value: number; label: string; sub: string }) {
  const R = 48, C = 2 * Math.PI * R;
  return (
    <svg viewBox="0 0 120 120" role="img" aria-label={`${label} ${sub}`}>
      <circle cx="60" cy="60" r={R} fill="none" stroke="var(--soft)" strokeWidth="12" />
      <circle cx="60" cy="60" r={R} fill="none" stroke="var(--acc)" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${C * Math.min(1, value)} ${C}`} transform="rotate(-90 60 60)" />
      <text x="60" y="62" textAnchor="middle" fontSize="22" fontWeight="600" style={{ fill: 'var(--fg)', fontFamily: 'var(--display)' }}>{label}</text>
      <text x="60" y="80" textAnchor="middle" fontSize="10">{sub}</text>
    </svg>
  );
}

const PCLS: Record<string, string> = { High: 'p-bad', Medium: 'p-warn', Low: 'p-n' };
const TYPES = ['All', 'Freight', 'Supplier', 'Customs', 'Clearance', 'Free issue', 'Export', 'Customer'];
type SortKey = 'priority' | 'ref' | 'type' | 'party' | 'stage' | 'age' | 'due';

function PendingTable({ rows }: { rows: Pending[] }) {
  const nav = useNavigate();
  const [type, setType] = useState('All');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ k: SortKey; asc: boolean }>({ k: 'priority', asc: true });
  const counts = useMemo(() => Object.fromEntries(TYPES.map((t) => [t, t === 'All' ? rows.length : rows.filter((r) => r.type === t).length])), [rows]);
  const list = useMemo(() => {
    const PR: Record<string, number> = { High: 0, Medium: 1, Low: 2 };
    const s = q.trim().toLowerCase();
    const xs = rows.filter((r) => (type === 'All' || r.type === type) && (!s || `${r.ref} ${r.party} ${r.stage} ${r.detail} ${r.project}`.toLowerCase().includes(s)));
    const val = (r: Pending) => sort.k === 'priority' ? PR[r.priority] : sort.k === 'age' ? r.age ?? -1 : sort.k === 'due' ? r.due ?? 9999 : String(r[sort.k] ?? '').toLowerCase();
    return [...xs].sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * (sort.asc ? 1 : -1); });
  }, [rows, type, q, sort]);
  const Th = ({ id, children, r }: { id: SortKey; children: ReactNode; r?: boolean }) => (
    <th className={`sort${r ? ' r' : ''}`} onClick={() => setSort({ k: id, asc: sort.k === id ? !sort.asc : true })}>
      {children} <i className={`ti ${sort.k === id ? (sort.asc ? 'ti-chevron-up' : 'ti-chevron-down') : 'ti-selector'}`} />
    </th>
  );
  return (
    <section className="dx-panel" aria-label="Pending transactions">
      <div className="dx-ph">
        <div><h3>Pending transactions</h3><span className="dx-muted">{rows.length} waiting · {rows.filter((r) => r.priority === 'High').length} high priority</span></div>
        <input className="dx-search" placeholder="Search reference, party, stage…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="dx-chips">
        {TYPES.map((t) => <button key={t} className={`dx-chip${type === t ? ' on' : ''}`} onClick={() => setType(t)} disabled={!counts[t] && t !== 'All'}>{t} <b>{counts[t]}</b></button>)}
      </div>
      <div className="dx-scroll">
        <table className="dx-table">
          <thead><tr><Th id="priority">Priority</Th><Th id="ref">Reference</Th><Th id="type">Function</Th><Th id="party">Party</Th><Th id="stage">Pending step</Th><Th id="due" r>Due</Th><Th id="age" r>Age</Th><th /></tr></thead>
          <tbody>
            {list.map((r, i) => (
              <tr key={i} className="cl" onClick={() => nav(r.link)}>
                <td><span className={`dx-pill ${PCLS[r.priority]}`}>{r.priority}</span></td>
                <td><b>{r.ref}</b>{r.project && <div className="dx-muted">{r.project}</div>}</td>
                <td>{r.type}<div className="dx-muted">{r.owner}</div></td>
                <td className="ell">{r.party}</td>
                <td><span style={{ fontWeight: 500 }}>{r.stage}</span><div className="dx-muted ell">{r.detail}</div></td>
                <td className="r">{r.due === undefined || r.due === null ? '—' : r.due <= 0 ? <b style={{ color: 'var(--bad)' }}>{r.due === 0 ? 'Today' : `${-r.due}d late`}</b> : `${r.due}d`}</td>
                <td className="r">{r.age === null ? '—' : `${r.age}d`}</td>
                <td className="r"><i className="ti ti-chevron-right dx-muted" /></td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={8} className="dx-empty">Nothing pending here. 🎉</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Notifications({ data, onRead }: { data: Overview['notifications']; onRead: () => void }) {
  const nav = useNavigate();
  return (
    <section className="dx-panel" aria-label="Notifications">
      <div className="dx-ph">
        <div><h3>Notifications</h3><span className="dx-muted">{data.unread ? `${data.unread} unread` : 'All caught up'}</span></div>
        {data.unread > 0 && <button className="dx-chip" onClick={async () => { await api.post('/notifications/read-all'); onRead(); }}>Mark all read</button>}
      </div>
      <ul className="dx-notes">
        {data.items.map((n) => (
          <li key={n.id} className={n.read_at ? '' : 'unread'} onClick={async () => { if (!n.read_at) await api.post(`/notifications/${n.id}/read`); if (n.link) nav(n.link); else onRead(); }}>
            <i className={`ti ${/supplier/i.test(n.title) ? 'ti-mail-check' : /pre-fil|arriv|eta/i.test(n.title) ? 'ti-alarm' : /quote|book|forward/i.test(n.title) ? 'ti-truck-delivery' : 'ti-bell'}`} />
            <div><div className="t">{n.title}</div><div className="dx-muted b">{n.body}</div><div className="dx-muted s">{fmtDateTime(n.created_at)}</div></div>
          </li>
        ))}
        {data.items.length === 0 && <li className="dx-empty">No notifications yet. Supplier submissions, ETA changes and pre-filing reminders appear here.</li>}
      </ul>
    </section>
  );
}

export function Dashboard() {
  usePage('Dashboard');
  const nav = useNavigate();
  const { me } = useAuth();
  const [skin, setSkin] = useState(() => store('lmpSkin', 'steel'));
  const [f, setF] = useState(() => JSON.parse(store('lmpDashFilters', '{}')) as Record<string, string>);
  useEffect(() => { try { localStorage.setItem('lmpSkin', skin); } catch { /* ignore */ } }, [skin]);
  useEffect(() => { try { localStorage.setItem('lmpDashFilters', JSON.stringify(f)); } catch { /* ignore */ } }, [f]);
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
  const { data, error, reload } = useApi<Overview>(`/overview?${qs}`);
  const set = (key: string, v: string) => setF({ ...f, [key]: v });
  const active = Object.values(f).some((v) => v && v !== 'month' && v !== 'all');

  const shell = (body: ReactNode) => (
    <div className="dx" data-skin={skin}>
      <div className="dx-skinbar" role="group" aria-label="Background">
        <b>Background</b>
        {SKINS.map((s) => <button key={s.id} className="dx-skin" aria-pressed={skin === s.id} onClick={() => setSkin(s.id)}><span style={{ background: s.sw }} />{s.label}</button>)}
      </div>
      {body}
    </div>
  );
  if (!data) return shell(<Loading error={error} />);
  const { vitals: v, import: im, clearance: cl, export: ex, costs: co, filters, free_issue: fi } = data;
  const fiTotal = Math.max(1, fi.pipeline.reduce((s, p) => s + p.count, 0));
  const money = (cur: string, n: number) => `${cur} ${k(n)}`;
  const fu = im.followup;
  const period = filters.periods[filters.period];
  const pipeTotal = Math.max(1, im.pipeline.reduce((s, p) => s + p.count, 0));
  const PIPE_C = ['var(--neutral)', 'var(--plan)', 'var(--warn)', 'var(--prog)', 'var(--good)'];
  const incTotal = Math.max(1, im.incoterms.reduce((s, x) => s + x.count, 0));
  const booking = (c: string) => ['EXW', 'FCA', 'FOB'].includes(c);
  const mixDone = (m: Mix[]) => { const t = m.reduce((s, r) => s + r.done + r.na + r.pending, 0); return t ? m.reduce((s, r) => s + r.done + r.na, 0) / t : 0; };
  const soTotal = Math.max(1, ex.status.reduce((s, x) => s + x.count, 0));
  const hello = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 17 ? 'Good afternoon' : 'Good evening';

  return shell(
    <>
      <header className="dx-head">
        <div className="dx-top">
          <div>
            <div className="dx-eyebrow">Fabtech LMP · Logistics control · {period}{filters.project ? ` · ${filters.project}` : ''}</div>
            <h1>{hello}, {me?.name?.split(' ')[0]}</h1>
          </div>
          <div className="dx-filters">
            <select className="dx-sel" aria-label="Period" value={filters.period} onChange={(e) => set('period', e.target.value)}>
              {Object.entries(filters.periods).map(([id, l]) => <option key={id} value={id}>{l}</option>)}
            </select>
            <select className="dx-sel" aria-label="Function" value={filters.trade} onChange={(e) => set('trade', e.target.value)}>
              <option value="all">All functions</option><option value="import">Import only</option><option value="free_issue">Free issue only</option><option value="export">Export only</option>
            </select>
            <select className="dx-sel" aria-label="Project" value={filters.project} onChange={(e) => set('project', e.target.value)}>
              <option value="">All projects</option>{filters.projects.map((p) => <option key={p}>{p}</option>)}
            </select>
            <select className="dx-sel" aria-label="Logistics Officer" value={f.officer ?? ''} onChange={(e) => set('officer', e.target.value)}>
              <option value="">All officers</option>{filters.officers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            {active && <button className="dx-btnb ghost" onClick={() => setF({})}>Reset</button>}
            <button className="dx-btnb" onClick={() => reload()}><i className="ti ti-refresh" /> Refresh</button>
          </div>
        </div>
        <div className="dx-vitals">
          <div className="dx-vital click" onClick={() => nav('/pos')}><span className="l">Open import POs</span><span className="v">{v.open_pos}</span><span className="s"><b>{v.partial_pos}</b> partial shipments</span></div>
          <div className="dx-vital"><span className="l">Arriving · 14 days</span><span className="v">{v.arriving_14d}</span><span className="s"><b>{fu.prefiling}</b> due for pre-filing</span></div>
          <div className="dx-vital click" onClick={() => nav('/clearances')}><span className="l">Clearances open</span><span className="v">{v.clearances_in_progress}</span><span className="s"><b>{v.cleared_period}</b> cleared · {period.toLowerCase()}</span></div>
          <div className="dx-vital click" onClick={() => nav('/free-issues')}><span className="l">Free issue open</span><span className="v">{v.open_fi}</span><span className="s"><b>{v.fi_ready}</b> ready to clear</span></div>
          <div className="dx-vital click" onClick={() => nav('/sos')}><span className="l">Open export SOs</span><span className="v">{v.open_sos}</span><span className="s"><b>{v.sos_due_7d}</b> ship within 7 days</span></div>
          <div className="dx-vital click" onClick={() => nav('/reports')}><span className="l">Logistics cost</span><span className="v">{aed(v.cost_period)}</span><span className="s"><Delta now={v.cost_period} prev={v.cost_prev} invert unit="%" /></span></div>
          <div className="dx-vital"><span className="l">Pending actions</span><span className="v">{v.pending}</span><span className="s"><span className="dx-dot" style={{ background: '#E5484D' }} /><b>{v.pending_high}</b> high priority</span></div>
        </div>
      </header>

      <div className="dx-work">
        <PendingTable rows={data.pending} />
        <Notifications data={data.notifications} onRead={reload} />
      </div>

      {im.show && (
        <Band acc="var(--plan)" label="Import and shipments" title={<>Import &amp;<br />Shipments</>} q="Where is every inbound shipment?" big={v.open_pos} bl="open import POs">
          <Card span={3} title="Shipment pipeline" link={['PO queue', '/pos']}>
            <div className="dx-stack" aria-label="POs by stage">{im.pipeline.map((p, i) => p.count ? <span key={p.stage} title={`${p.stage}: ${p.count}`} style={{ width: `${(p.count / pipeTotal) * 100}%`, background: PIPE_C[i] }} /> : null)}</div>
            <ul className="dx-list">{im.pipeline.map((p, i) => <li key={p.stage}><div className="n"><span className="dx-dot" style={{ background: PIPE_C[i] }} />{p.stage}</div><b className="num">{p.count}</b></li>)}</ul>
          </Card>
          <Card span={3} title="Incoterm follow-up">
            <div className="dx-tiles">
              <Tile v={fu.freight_to_arrange} l="freight to arrange" c={fu.freight_to_arrange ? 'var(--bad)' : undefined} />
              <Tile v={fu.quotes_out} l="quotes requested" />
              <Tile v={fu.quotes_in} l="quotes to award" c={fu.quotes_in ? 'var(--warn)' : undefined} />
              <Tile v={fu.awaiting_forwarder} l="awaiting forwarder" />
              <Tile v={fu.supplier_link + fu.awaiting_supplier} l="awaiting supplier" c={fu.supplier_link ? 'var(--warn)' : undefined} />
              <Tile v={fu.supplier_review} l="notices to review" c={fu.supplier_review ? 'var(--warn)' : undefined} />
            </div>
          </Card>
          <Card span={3} title="Arrivals · next 14 days" extra={<span className="dx-muted">{im.arrivals.length}</span>}>
            <ul className="dx-list">
              {im.arrivals.map((a) => {
                const d = Math.round((Date.parse(a.eta) - Date.parse(new Date().toISOString().slice(0, 10))) / 864e5);
                return <li key={`${a.id}-${a.seq}`} className="cl" onClick={() => nav(a.id < 0 ? `/free-issues/${-a.id}` : `/pos/${a.id}`)}><div><div className="n">{a.po_number}{a.seq ? ` · C${a.seq}` : ''} · {a.vendor}</div><div className="m">{a.vessel || '—'} · {a.bl_awb || 'no BL/AWB'} · ETA {fmtDate(a.eta)}</div></div>
                  <span className={`dx-pill ${d < 0 ? 'p-bad' : d <= 3 ? 'p-warn' : 'p-good'}`}>{d < 0 ? `${-d}d late` : d === 0 ? 'Today' : `${d}d`}</span></li>;
              })}
              {im.arrivals.length === 0 && <li className="dx-empty">No arrivals due.</li>}
            </ul>
          </Card>
          <Card span={3} title="Incoterm mix" extra={<span className="dx-muted">open POs</span>}>
            <div className="dx-stack">{im.incoterms.map((x) => <span key={x.code} title={`${x.code}: ${x.count}`} style={{ width: `${(x.count / incTotal) * 100}%`, background: booking(x.code) ? 'var(--plan)' : x.code === 'NOT SET' ? 'var(--bad)' : 'var(--prog)' }} />)}</div>
            <div className="dx-legend"><span style={{ '--c': 'var(--plan)' } as CSSProperties}><i />We book freight</span><span style={{ '--c': 'var(--prog)' } as CSSProperties}><i />Supplier ships</span></div>
            <ul className="dx-list">{im.incoterms.map((x) => <li key={x.code}><div className="n">{x.code}<span className="dx-muted"> · {booking(x.code) ? 'forwarder booking' : x.code === 'NOT SET' ? 'needs Incoterm' : 'supplier notification'}</span></div><b className="num">{x.count}</b></li>)}</ul>
          </Card>
        </Band>
      )}

      {cl.show && (
        <Band acc="var(--prog)" label="Customs clearance" title={<>Customs<br />Clearance</>} q="Are arrived goods clearing fast?" big={cl.avg_days === null ? '—' : `${cl.avg_days}d`} bl={`avg time to clear · ${period.toLowerCase()}`}>
          <Card span={3} title="Clearance status" link={['Clearances', '/clearances']}>
            <div className="dx-tiles two">
              <Tile v={cl.ready} l="arrived, not converted" c={cl.ready ? 'var(--bad)' : undefined} />
              <Tile v={v.clearances_in_progress} l="in progress" c="var(--prog)" />
              <Tile v={cl.cleared_period} l={`cleared · ${period.toLowerCase()}`} c="var(--good)" />
              <Tile v={cl.avg_days === null ? '—' : `${cl.avg_days}d`} l={cl.avg_days_prev === null ? 'avg days to clear' : `avg days · was ${cl.avg_days_prev}d`} />
            </div>
          </Card>
          <Card span={4} title="Open activities by step" extra={<span className="dx-muted">done · n/a · open</span>}>
            <div className="dx-gw"><Ring value={mixDone(cl.activity_mix)} label={`${Math.round(mixDone(cl.activity_mix) * 100)}%`} sub="steps done" /><MixBars rows={cl.activity_mix} /></div>
          </Card>
          <Card span={5} title="Clearances in progress">
            <ul className="dx-list">
              {cl.in_progress.map((c) => (
                <li key={c.id} className="cl" onClick={() => nav(`/clearances/${c.id}`)}>
                  <div><div className="n">{c.ref} · {c.po_number}{c.seq ? ` · C${c.seq}` : ''} · {c.vendor}</div><div className="m"><span className="dx-mini"><i style={{ width: `${pct(c.done, c.total)}%` }} /></span>{c.done}/{c.total} steps · next: {c.next_activity ?? 'mark cleared'} · {aed(c.cost)} spent</div></div>
                  <span className="dx-pill p-n">{Math.max(0, Math.floor((Date.now() - Date.parse(c.created_at)) / 864e5))}d open</span>
                </li>
              ))}
              {cl.in_progress.length === 0 && <li className="dx-empty">No clearances in progress.</li>}
            </ul>
          </Card>
        </Band>
      )}

      {fi.show && (
        <Band acc="var(--fi)" label="Free issue material" title={<>Free issue<br />Material</>} q="Is customer-supplied material clearing on time?" big={fi.open} bl={`open lines · ${fi.lines} in total`}>
          <Card span={3} title="Line pipeline" link={['Free issue lines', '/free-issues']}>
            <div className="dx-stack" aria-label="Free issue lines by stage">{fi.pipeline.map((p, i) => p.count ? <span key={p.stage} title={`${p.stage}: ${p.count}`} style={{ width: `${(p.count / fiTotal) * 100}%`, background: PIPE_C[i] }} /> : null)}</div>
            <ul className="dx-list">{fi.pipeline.map((p, i) => <li key={p.stage}><div className="n"><span className="dx-dot" style={{ background: PIPE_C[i] }} />{p.stage}</div><b className="num">{p.count}</b></li>)}</ul>
          </Card>
          <Card span={3} title="Clearance and documents">
            <div className="dx-tiles">
              <Tile v={fi.ready} l="arrived, not converted" c={fi.ready ? 'var(--bad)' : undefined} onClick={() => nav('/free-issues')} />
              <Tile v={fi.in_clearance} l="clearances in progress" c="var(--prog)" />
              <Tile v={fi.cleared_period} l={`cleared · ${period.toLowerCase()}`} c="var(--good)" />
              <Tile v={fi.avg_days === null ? '—' : `${fi.avg_days}d`} l={fi.avg_days_prev === null ? 'avg days to clear' : `avg days · was ${fi.avg_days_prev}d`} />
              <Tile v={`${fi.consignments.arrived}/${fi.consignments.total}`} l={`consignments arrived`} />
              <Tile v={fi.missing_docs} l="lines missing documents" c={fi.missing_docs ? 'var(--warn)' : undefined} />
            </div>
          </Card>
          <Card span={3} title="Cost to clear" extra={<span className="dx-muted">all time</span>}>
            <div className="dx-tiles two" style={{ marginBottom: 10 }}>
              <Tile v={fi.avg_cost_cleared === null ? '—' : aed(fi.avg_cost_cleared)} l="avg per cleared line" />
              <Tile v={fi.cost_ratio === null ? '—' : `${(fi.cost_ratio * 100).toFixed(1)}%`} l="of invoice value (AED)" c={fi.cost_ratio !== null && fi.cost_ratio > 0.05 ? 'var(--warn)' : undefined} />
            </div>
            <Bars rows={fi.cost_by_customer} color="var(--fi)" />
          </Card>
          <Card span={3} title="Open lines by customer" extra={<span className="dx-muted">{fi.value_open.map((x) => money(x.currency, x.amount)).join(' · ') || 'no open value'}</span>}>
            <Bars rows={fi.by_customer} color="var(--fi)" fmt={(n) => `${n}`} />
            <div className="dx-ct" style={{ marginTop: 8 }}><h3>By agent</h3></div>
            <Bars rows={fi.by_agent.slice(0, 3)} color="var(--neutral)" fmt={(n) => `${n}`} />
          </Card>
          {fi.active.length > 0 && <Card span={6} title="Free issue clearances in progress">
            <ul className="dx-list">
              {fi.active.map((c) => (
                <li key={c.id} className="cl" onClick={() => nav(`/clearances/${c.id}`)}>
                  <div><div className="n">{c.ref} · {c.po_number}{c.seq ? ` · C${c.seq}` : ''} · {c.vendor}</div><div className="m"><span className="dx-mini" style={{ '--prog': 'var(--fi)' } as CSSProperties}><i style={{ width: `${pct(c.done, c.total)}%` }} /></span>{c.done}/{c.total} steps · next: {c.next_activity ?? 'mark cleared'} · {aed(c.cost)} spent</div></div>
                  <span className="dx-pill p-n">{Math.max(0, Math.floor((Date.now() - Date.parse(c.created_at)) / 864e5))}d open</span>
                </li>
              ))}
            </ul>
          </Card>}
        </Band>
      )}

      {ex.show && (
        <Band acc="var(--eff)" label="Export" title={<>Export<br />Shipments</>} q="Will every export ship on time?" big={v.open_sos} bl={`open SOs · ${aed(ex.value_open)}`}>
          <Card span={3} title="SO document status" link={['SO queue', '/sos']}>
            <div className="dx-stack">{ex.status.map((s, i) => s.count ? <span key={s.status} style={{ width: `${(s.count / soTotal) * 100}%`, background: ['var(--neutral)', 'var(--eff)', 'var(--good)'][i] }} title={`${s.status}: ${s.count}`} /> : null)}</div>
            <div className="dx-tiles">{ex.status.map((s, i) => <Tile key={s.status} v={s.count} l={s.status.toLowerCase()} c={['', 'var(--eff)', 'var(--good)'][i] || undefined} />)}</div>
          </Card>
          {ex.followup && <Card span={3} title="Export Incoterm follow-up">
            <div className="dx-tiles">
              <Tile v={ex.followup.freight_to_book} l="freight to book" c={ex.followup.freight_to_book ? 'var(--bad)' : undefined} />
              <Tile v={ex.followup.quotes_in + ex.followup.quotes_out} l={`quotes · ${ex.followup.quotes_in} to award`} c={ex.followup.quotes_in ? 'var(--warn)' : undefined} />
              <Tile v={ex.followup.insurance} l="insurance needed" c={ex.followup.insurance ? 'var(--warn)' : undefined} />
              <Tile v={ex.followup.customer_link + ex.followup.awaiting_customer} l="awaiting customer" c={ex.followup.customer_link ? 'var(--warn)' : undefined} />
              <Tile v={ex.followup.customer_review} l="buyer bookings to review" c={ex.followup.customer_review ? 'var(--warn)' : undefined} />
              <Tile v={ex.followup.preship} l="export docs due ≤3d" c={ex.followup.preship ? 'var(--bad)' : undefined} />
            </div>
          </Card>}
          <Card span={ex.followup ? 3 : 4} title="Export activities open" extra={<span className="dx-muted">done · n/a · open</span>}>
            <MixBars rows={ex.activity_mix} />
          </Card>
          <Card span={ex.followup ? 3 : 5} title="Ship dates coming up">
            <ul className="dx-list">
              {ex.due.map((s) => (
                <li key={s.id} className="cl" onClick={() => nav(`/sos/${s.id}`)}>
                  <div><div className="n">{s.so_number} · {s.customer}</div><div className="m"><span className="dx-mini" style={{ '--prog': 'var(--eff)' } as CSSProperties}><i style={{ width: `${pct(s.done, s.total)}%` }} /></span>{s.done}/{s.total} documents · {s.destination || '—'} · ships {fmtDate(s.ship_date)}</div></div>
                  <span className={`dx-pill ${s.days_left < 0 ? 'p-bad' : s.days_left <= 5 ? 'p-bad' : s.days_left <= 14 ? 'p-warn' : 'p-good'}`}>{s.days_left < 0 ? `${-s.days_left}d late` : `${s.days_left}d left`}</span>
                </li>
              ))}
              {ex.due.length === 0 && <li className="dx-empty">No open export SOs with a ship date.</li>}
            </ul>
          </Card>
        </Band>
      )}

      <Band acc="var(--fin)" label="Costs" title={<>Logistics<br />Costs</>} q="What are we spending, and where?" big={aed(co.period)} bl={`${co.lines} postings · ${period.toLowerCase()}`}>
        <Card span={4} title="Monthly cost · 6 months" link={['Reports', '/reports']}>
          <Trend rows={co.trend} />
          <div className="dx-legend"><span style={{ '--c': 'var(--plan)' } as CSSProperties}><i />Import {aed(co.import)}</span><span style={{ '--c': 'var(--fi)' } as CSSProperties}><i />Free issue {aed(co.free_issue)}</span><span style={{ '--c': 'var(--eff)' } as CSSProperties}><i />Export {aed(co.export)}</span></div>
        </Card>
        <Card span={4} title="By project"><Bars rows={co.byProject} /></Card>
        <Card span={4} title="By payment account"><Bars rows={co.byAccount} color="var(--neutral)" /><div className="dx-ct" style={{ marginTop: 6 }}><h3>Top cost items</h3></div><Bars rows={co.byActivity.slice(0, 3)} color="var(--fin)" /></Card>
      </Band>
      <p className="dx-note">Figures follow the filters at the top. Click any count, row or link to open the underlying POs, free issue lines, clearances or SOs. Your background and filters are remembered on this device.</p>
    </>,
  );
}
