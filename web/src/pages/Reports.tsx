import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { fmtDate, Loading, useApi, usePage } from '../components/ui';

type Dim = 'project' | 'partner' | 'category' | 'activity' | 'account' | 'incoterm' | 'month' | 'direction' | 'officer';
interface Group { key: string; amount: number; import: number; free_issue: number; export: number; lines: number; orders: number; per_order: number; share: number; posted: number }
interface Line { id: number; date: string; direction: 'IMPORT' | 'EXPORT'; source: 'PO' | 'FI' | 'SO'; order_id: number; order_number: string; partner: string; project: string; incoterm: string; consignment: number | null; ref: string; ref_id: number; activity: string; category: string; account: string; reference: string; amount: number; posted: boolean }
interface Roll { type: 'PO' | 'FI' | 'SO'; id: number; order_number: string; partner: string; project: string; incoterm: string; officer: string | null; order_value: number | null; refs: string[]; status: string; cats: Record<string, number>; total: number; posted: number; unposted: number; cost_pct: number | null; lines: number; first: string; last: string }
interface Report {
  kpis: { total: number; import: number; free_issue: number; fis: number; avg_fi: number | null; export: number; posted: number; unposted: number; prev_total: number | null; pos: number; sos: number; lines: number; avg_po: number | null; avg_so: number | null; cost_ratio: number | null; avg_days_to_clear: number | null };
  insights: { tone: 'info' | 'good' | 'warn'; text: string }[];
  groups: Record<Dim, Group[]>;
  rollup: Roll[];
  lines: Line[];
  free_issue: FISection | null;
  options: { projects: string[]; partners: string[]; categories: string[]; accounts: string[]; incoterms: string[]; dimensions: Record<string, string> };
}

interface FISection {
  lines: number; partial: number; consignments: number; clearances: number; status: { status: string; count: number }[]; value: { currency: string; amount: number }[];
  cost: number; avg_days_to_clear: number | null; by_customer: Group[]; by_category: Group[]; by_project: Group[];
  rows: { id: number; fi_number: string; customer: string; project: string; agent: string; invoice_ref: string; invoice_amount: number; currency: string; quantity: number; uom: string;
    consignments: number; clearances: number; cleared: number; status: string; ship_status: string; refs: string[]; cost: number; cost_pct: number | null }[];
}

const CATS = ['Freight', 'Port & DO', 'Customs & duty', 'Certificates', 'Other'];
const CAT_C: Record<string, string> = { Freight: 'var(--plan)', 'Port & DO': 'var(--prog)', 'Customs & duty': 'var(--eff)', Certificates: 'var(--fin)', Other: 'var(--neutral)' };
const DIMS: [Dim, string][] = [['project', 'Project'], ['category', 'Cost category'], ['activity', 'Activity'], ['partner', 'Vendor / customer'], ['account', 'Payment account'], ['incoterm', 'Incoterm'], ['month', 'Month'], ['direction', 'Import / free issue / export'], ['officer', 'Logistics Officer']];
const FILTERABLE: Partial<Record<Dim, string>> = { project: 'project', partner: 'partner', category: 'category', account: 'account', incoterm: 'incoterm' };
const SKINS = [['steel', 'Steel grey', '#D9E1EA'], ['navy', 'Fabtech navy', '#1F3864'], ['midnight', 'Midnight', '#0B1322'], ['ice', 'Ice white', '#F4F7FA'], ['sand', 'Desert sand', '#EAE3D6']];

const n0 = (n: number) => Math.round(n).toLocaleString('en-US');
const k = (n: number) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : Math.abs(n) >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : n0(n));
const aedK = (n: number) => `AED ${k(n)}`;
const pc = (x: number | null, d = 0) => (x === null ? '—' : `${(x * 100).toFixed(d)}%`);
const ym = (s: string) => new Date(s + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
const store = (key: string, fb: string) => { try { return localStorage.getItem(key) || fb; } catch { return fb; } };
const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

function preset(id: string): { from: string; to: string } {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  switch (id) {
    case 'month': return { from: iso(new Date(y, m, 1)), to: '' };
    case 'lastmonth': return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
    case 'quarter': return { from: iso(new Date(y, Math.floor(m / 3) * 3, 1)), to: '' };
    case 'ytd': return { from: iso(new Date(y, 0, 1)), to: '' };
    case '12m': return { from: iso(new Date(y, m - 11, 1)), to: '' };
    default: return { from: '', to: '' };
  }
}
const PRESETS: [string, string][] = [['month', 'This month'], ['lastmonth', 'Last month'], ['quarter', 'This quarter'], ['ytd', 'Year to date'], ['12m', 'Last 12 months'], ['all', 'All time'], ['custom', 'Custom dates']];

type F = { period: string; from: string; to: string; direction: string; basis: string; project: string; partner: string; category: string; account: string; incoterm: string; q: string };
const EMPTY: F = { period: '12m', from: '', to: '', direction: 'all', basis: 'incurred', project: '', partner: '', category: '', account: '', incoterm: '', q: '' };

function useSort<T>(rows: T[], init: keyof T, desc = true) {
  const [s, setS] = useState<{ k: keyof T; desc: boolean }>({ k: init, desc });
  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const x = a[s.k] as unknown, y = b[s.k] as unknown;
    const c = typeof x === 'number' || typeof y === 'number' ? ((x as number) ?? -Infinity) - ((y as number) ?? -Infinity) : String(x ?? '').localeCompare(String(y ?? ''));
    return s.desc ? -c : c;
  }), [rows, s]);
  const Th = ({ id, children, r }: { id: keyof T; children: ReactNode; r?: boolean }) => (
    <th className={`sort${r ? ' r' : ''}`} onClick={() => setS({ k: id, desc: s.k === id ? !s.desc : typeof rows[0]?.[id] === 'number' })}>
      {children} <i className={`ti ${s.k === id ? (s.desc ? 'ti-chevron-down' : 'ti-chevron-up') : 'ti-selector'}`} />
    </th>
  );
  return { sorted, Th };
}

function Panel({ title, sub, span, children, right }: { title: string; sub?: string; span: number; children: ReactNode; right?: ReactNode }) {
  return <section className="rp-panel" style={{ gridColumn: `span ${span}` }}><div className="dx-ct"><h3>{title}{sub && <span className="dx-muted" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}> · {sub}</span>}</h3>{right}</div>{children}</section>;
}

function Trend({ rows }: { rows: Group[] }) {
  if (!rows.length) return <div className="dx-empty">No costs in this period.</div>;
  const W = 640, H = 210, L = 46, B = 24, T = 10, max = Math.max(1, ...rows.map((r) => r.amount)) * 1.12, bw = (W - L - 8) / rows.length;
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => (max / 1.12) * f);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Logistics cost by month">
      {ticks.map((t) => <g key={t}><line x1={L} x2={W - 8} y1={y(t)} y2={y(t)} stroke="var(--grid)" /><text x={L - 6} y={y(t) + 3.5} textAnchor="end" fontSize="10">{k(t)}</text></g>)}
      {rows.map((r, i) => {
        const x0 = L + i * bw + bw * 0.2, w = Math.min(46, bw * 0.6);
        return (
          <g key={r.key}>
            <rect x={x0} y={y(r.import)} width={w} height={y(0) - y(r.import)} rx="2" fill="var(--plan)"><title>{`${ym(r.key)} import AED ${n0(r.import)}`}</title></rect>
            <rect x={x0} y={y(r.import + r.free_issue)} width={w} height={y(r.import) - y(r.import + r.free_issue)} rx="2" fill="var(--fi)"><title>{`${ym(r.key)} free issue AED ${n0(r.free_issue)}`}</title></rect>
            <rect x={x0} y={y(r.amount)} width={w} height={y(r.import + r.free_issue) - y(r.amount)} rx="2" fill="var(--eff)"><title>{`${ym(r.key)} export AED ${n0(r.export)}`}</title></rect>
            <text x={x0 + w / 2} y={y(r.amount) - 5} textAnchor="middle" fontSize="10" style={{ fill: 'var(--fg)', fontWeight: 600 }}>{k(r.amount)}</text>
            <text x={x0 + w / 2} y={H - 7} textAnchor="middle" fontSize="10">{ym(r.key)}</text>
          </g>
        );
      })}
    </svg>
  );
}
function Donut({ rows, total }: { rows: Group[]; total: number }) {
  const R = 54, C = 2 * Math.PI * R;
  let off = 0;
  return (
    <svg viewBox="0 0 140 140" role="img" aria-label="Cost by category" style={{ maxWidth: 150 }}>
      <circle cx="70" cy="70" r={R} fill="none" stroke="var(--soft)" strokeWidth="18" />
      {rows.map((r) => { const len = C * r.share; const el = <circle key={r.key} cx="70" cy="70" r={R} fill="none" stroke={CAT_C[r.key] ?? 'var(--neutral)'} strokeWidth="18" strokeDasharray={`${Math.max(0, len - 1.5)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 70 70)"><title>{`${r.key}: ${pc(r.share)}`}</title></circle>; off += len; return el; })}
      <text x="70" y="68" textAnchor="middle" fontSize="17" fontWeight="600" style={{ fill: 'var(--fg)', fontFamily: 'var(--display)' }}>{aedK(total)}</text>
      <text x="70" y="85" textAnchor="middle" fontSize="9.5">total cost</text>
    </svg>
  );
}
function HBars({ rows, onPick, split = true, limit = 7 }: { rows: Group[]; onPick?: (k: string) => void; split?: boolean; limit?: number }) {
  const max = Math.max(1, ...rows.map((r) => r.amount));
  if (!rows.length) return <div className="dx-empty">No costs in this period.</div>;
  return <div style={{ display: 'grid', gap: 8 }}>{rows.slice(0, limit).map((r) => (
    <div key={r.key} className={`rp-hbar${onPick ? ' click' : ''}`} onClick={() => onPick?.(r.key)} title={onPick ? `Filter to ${r.key}` : undefined}>
      <span className="lbl">{r.key}</span>
      <div className="dx-track" style={{ display: 'flex' }}>
        {split ? <><i style={{ position: 'static', width: `${(r.import / max) * 100}%`, background: 'var(--plan)', borderRadius: 0 }} /><i style={{ position: 'static', width: `${(r.free_issue / max) * 100}%`, background: 'var(--fi)', borderRadius: 0 }} /><i style={{ position: 'static', width: `${(r.export / max) * 100}%`, background: 'var(--eff)', borderRadius: 0 }} /></>
          : <i style={{ width: `${(r.amount / max) * 100}%`, background: 'var(--acc, var(--plan))' }} />}
      </div>
      <span className="num"><b>{k(r.amount)}</b> <span className="dx-muted">{pc(r.share)}</span></span>
    </div>
  ))}</div>;
}

export function Reports() {
  usePage('Reports');
  const nav = useNavigate();
  const [skin, setSkin] = useState(() => store('lmpSkin', 'steel'));
  const [f, setF] = useState<F>(() => ({ ...EMPTY, ...JSON.parse(store('lmpReportFilters', '{}')) }));
  const [tab, setTab] = useState(() => store('lmpReportTab', 'overview'));
  const [dim, setDim] = useState<Dim>('project');
  useEffect(() => { try { localStorage.setItem('lmpSkin', skin); localStorage.setItem('lmpReportFilters', JSON.stringify(f)); localStorage.setItem('lmpReportTab', tab); } catch { /* ignore */ } }, [skin, f, tab]);
  const range = f.period === 'custom' ? { from: f.from, to: f.to } : preset(f.period);
  const params = { ...f, ...range } as Record<string, string>;
  delete params.period;
  const qs = new URLSearchParams(Object.entries(params).filter(([key, v]) => v && !(key === 'direction' && v === 'all') && !(key === 'basis' && v === 'incurred'))).toString();
  const { data, error } = useApi<Report>(`/reports/cost?${qs}`);
  const set = (key: keyof F, v: string) => setF({ ...f, [key]: v });
  const pick = (d: Dim) => FILTERABLE[d] ? (key: string) => set(FILTERABLE[d] as keyof F, key) : undefined;
  const periodLabel = f.period === 'custom' ? `${f.from ? fmtDate(f.from) : 'start'} – ${f.to ? fmtDate(f.to) : 'today'}` : PRESETS.find((p) => p[0] === f.period)?.[1] ?? '';
  const chips = (['project', 'partner', 'category', 'account', 'incoterm', 'q'] as (keyof F)[]).filter((key) => f[key]);

  const shell = (body: ReactNode) => (
    <div className="dx" data-skin={skin}>
      <div className="dx-skinbar" role="group" aria-label="Background"><b>Background</b>
        {SKINS.map(([id, l, sw]) => <button key={id} className="dx-skin" aria-pressed={skin === id} onClick={() => setSkin(id)}><span style={{ background: sw }} />{l}</button>)}
      </div>
      <header className="dx-head">
        <div className="dx-top">
          <div><div className="dx-eyebrow">Fabtech LMP · Cost reports · {periodLabel}</div><h1>Logistics Cost Report</h1></div>
          <div className="dx-filters">
            <div className="rp-export">
              <a className="dx-btnb" href={`/api/reports/cost.xlsx?${qs}`}><i className="ti ti-file-spreadsheet" /> Excel workbook</a>
              <a className="dx-btnb ghost" href={`/api/reports/rollup.csv?${qs}`}><i className="ti ti-download" /> Roll-up CSV</a>
              <a className="dx-btnb ghost" href={`/api/reports/lines.csv?${qs}`}><i className="ti ti-download" /> Cost lines CSV</a>
            </div>
          </div>
        </div>
        <div className="rp-filters">
          <label><span>Period</span><select className="dx-sel" value={f.period} onChange={(e) => set('period', e.target.value)}>{PRESETS.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</select></label>
          {f.period === 'custom' && <>
            <label><span>From</span><input className="dx-sel" type="date" value={f.from} onChange={(e) => set('from', e.target.value)} /></label>
            <label><span>To</span><input className="dx-sel" type="date" value={f.to} onChange={(e) => set('to', e.target.value)} /></label>
          </>}
          <label><span>Function</span><select className="dx-sel" value={f.direction} onChange={(e) => set('direction', e.target.value)}><option value="all">All functions</option><option value="IMPORT">Import (PO)</option><option value="FREE_ISSUE">Free issue</option><option value="EXPORT">Export (SO)</option></select></label>
          <label><span>Cost basis</span><select className="dx-sel" value={f.basis} onChange={(e) => set('basis', e.target.value)}><option value="incurred">All paid costs</option><option value="posted">Posted to projects</option></select></label>
          <label><span>Project</span><select className="dx-sel" value={f.project} onChange={(e) => set('project', e.target.value)}><option value="">All</option>{data?.options.projects.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label><span>Vendor / customer</span><select className="dx-sel" value={f.partner} onChange={(e) => set('partner', e.target.value)}><option value="">All</option>{data?.options.partners.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label><span>Cost category</span><select className="dx-sel" value={f.category} onChange={(e) => set('category', e.target.value)}><option value="">All</option>{data?.options.categories.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label><span>Payment account</span><select className="dx-sel" value={f.account} onChange={(e) => set('account', e.target.value)}><option value="">All</option>{data?.options.accounts.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label><span>Incoterm</span><select className="dx-sel" value={f.incoterm} onChange={(e) => set('incoterm', e.target.value)}><option value="">All</option>{data?.options.incoterms.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label><span>Search</span><input className="dx-sel" placeholder="PO, SO, ref…" value={f.q} onChange={(e) => set('q', e.target.value)} style={{ width: 130 }} /></label>
          <button className="dx-btnb ghost" style={{ alignSelf: 'flex-end' }} onClick={() => setF(EMPTY)}>Reset</button>
        </div>
        {chips.length > 0 && <div className="rp-chips">{chips.map((key) => <span key={key} className="rp-fchip">{key === 'q' ? `“${f.q}”` : f[key]}<button aria-label="Remove filter" onClick={() => set(key, '')}>×</button></span>)}</div>}
      </header>
      {body}
    </div>
  );
  if (!data) return shell(<Loading error={error} />);
  const { kpis: K, groups: G } = data;
  const delta = K.prev_total ? (K.total - K.prev_total) / K.prev_total : null;

  return shell(
    <>
      <div className="rp-kpis">
        <div className="rp-kpi lead"><span className="l">Total logistics cost</span><span className="v">{aedK(K.total)}</span><span className="s">{delta === null ? `${K.lines} cost lines` : <span style={{ color: delta > 0 ? 'var(--bad)' : 'var(--good)' }}>{delta > 0 ? '▲' : '▼'} {pc(Math.abs(delta))} vs previous period</span>}</span></div>
        <div className="rp-kpi"><span className="l">Import · {K.pos} POs</span><span className="v" style={{ color: 'var(--plan)' }}>{aedK(K.import)}</span><span className="s">avg {K.avg_po === null ? '—' : aedK(K.avg_po)} per PO</span></div>
        <div className="rp-kpi click" onClick={() => data.free_issue && setTab('free_issue')}><span className="l">Free issue · {K.fis} lines</span><span className="v" style={{ color: 'var(--fi)' }}>{aedK(K.free_issue)}</span><span className="s">avg {K.avg_fi === null ? '—' : aedK(K.avg_fi)} per line</span></div>
        <div className="rp-kpi"><span className="l">Export · {K.sos} SOs</span><span className="v" style={{ color: 'var(--eff)' }}>{aedK(K.export)}</span><span className="s">avg {K.avg_so === null ? '—' : aedK(K.avg_so)} per SO</span></div>
        <div className="rp-kpi"><span className="l">Cost / order value</span><span className="v">{pc(K.cost_ratio, 1)}</span><span className="s">logistics cost ratio</span></div>
        <div className="rp-kpi"><span className="l">Posted to projects</span><span className="v" style={{ color: 'var(--good)' }}>{aedK(K.posted)}</span><span className="s">{K.unposted > 0 ? <><b style={{ color: 'var(--warn)' }}>{aedK(K.unposted)}</b> paid, not posted</> : 'everything posted'}</span></div>
        <div className="rp-kpi"><span className="l">Avg days to clear</span><span className="v">{K.avg_days_to_clear ?? '—'}</span><span className="s">convert → cleared</span></div>
      </div>

      {data.insights.length > 0 && (
        <section className="rp-insights" aria-label="Insights">
          <h3><i className="ti ti-bulb" /> What the numbers say</h3>
          <ul>{data.insights.map((i, x) => <li key={x} className={i.tone}><i className={`ti ${i.tone === 'warn' ? 'ti-alert-triangle' : i.tone === 'good' ? 'ti-trending-down' : 'ti-point-filled'}`} />{i.text}</li>)}</ul>
        </section>
      )}

      <nav className="rp-tabs" role="tablist">
        {[['overview', 'Overview', 'ti-layout-dashboard'], ...(data.free_issue ? [['free_issue', 'Free issue material', 'ti-gift']] : []), ['attribute', 'Cost by attribute', 'ti-chart-bar'], ['rollup', 'PO / FI / SO roll-up', 'ti-stack-2'], ['lines', `Cost lines (${K.lines})`, 'ti-list-details']].map(([id, l, ic]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}><i className={`ti ${ic}`} />{l}</button>
        ))}
      </nav>

      {tab === 'overview' && (
        <div className="rp-grid">
          <Panel span={8} title="Cost by month" sub="import, free issue and export">
            <Trend rows={G.month} />
            <div className="dx-legend"><span style={{ '--c': 'var(--plan)' } as CSSProperties}><i />Import {aedK(K.import)}</span><span style={{ '--c': 'var(--fi)' } as CSSProperties}><i />Free issue {aedK(K.free_issue)}</span><span style={{ '--c': 'var(--eff)' } as CSSProperties}><i />Export {aedK(K.export)}</span></div>
          </Panel>
          <Panel span={4} title="Where the money goes" sub="cost category">
            <div className="rp-donut"><Donut rows={G.category} total={K.total} />
              <ul className="dx-list">{G.category.map((c) => <li key={c.key} className="cl" onClick={() => set('category', c.key)}><div className="n"><span className="dx-dot" style={{ background: CAT_C[c.key] }} />{c.key}</div><span className="num"><b>{k(c.amount)}</b> <span className="dx-muted">{pc(c.share)}</span></span></li>)}</ul>
            </div>
          </Panel>
          <Panel span={4} title="By project" right={<span className="dx-muted">click to filter</span>}><HBars rows={G.project} onPick={pick('project')} /></Panel>
          <Panel span={4} title="By payment account"><HBars rows={G.account} onPick={pick('account')} /></Panel>
          <Panel span={4} title="By activity"><HBars rows={G.activity} /></Panel>
          <Panel span={5} title="By incoterm" sub="average cost per order">
            <table className="dx-table rp-mini"><thead><tr><th>Incoterm</th><th className="r">Orders</th><th className="r">Total</th><th className="r">Avg / order</th></tr></thead>
              <tbody>{G.incoterm.map((g) => <tr key={g.key} className="cl" onClick={() => set('incoterm', g.key === 'Not set' ? '' : g.key)}><td><b>{g.key}</b></td><td className="r">{g.orders}</td><td className="r">{n0(g.amount)}</td><td className="r"><b>{n0(g.per_order)}</b></td></tr>)}</tbody></table>
          </Panel>
          <Panel span={7} title="Costliest orders" sub="click to open" right={<a className="rp-link" onClick={() => setTab('rollup')}>Full roll-up →</a>}>
            <table className="dx-table rp-mini">
              <thead><tr><th>PO / SO</th><th>Vendor / customer</th><th>Project</th><th className="r">Order value</th><th className="r">Cost</th><th className="r">% of value</th></tr></thead>
              <tbody>{data.rollup.slice(0, 6).map((r) => (
                <tr key={r.type + r.id} className="cl" onClick={() => nav(r.type === 'PO' ? `/pos/${r.id}` : r.type === 'FI' ? `/free-issues/${r.id}` : `/sos/${r.id}`)}>
                  <td><span className={`dx-pill p-${r.type.toLowerCase()}`}>{r.type}</span> <b>{r.order_number}</b></td><td className="ell">{r.partner}</td><td>{r.project}</td>
                  <td className="r">{r.order_value === null ? '—' : n0(r.order_value)}</td><td className="r"><b>{n0(r.total)}</b></td>
                  <td className="r"><span className={`dx-pill ${r.cost_pct !== null && K.cost_ratio !== null && r.cost_pct > K.cost_ratio * 1.5 ? 'p-bad' : 'p-n'}`}>{pc(r.cost_pct, 1)}</span></td>
                </tr>))}</tbody>
            </table>
          </Panel>
        </div>
      )}

      {tab === 'free_issue' && data.free_issue && <FreeIssueTab fi={data.free_issue} total={K.total} onPick={(d, key) => pick(d)?.(key)} />}
      {tab === 'attribute' && <AttributeTab groups={G} dim={dim} setDim={setDim} total={K.total} onPick={(d, key) => pick(d)?.(key)} />}
      {tab === 'rollup' && <RollupTab rows={data.rollup} lines={data.lines} ratio={K.cost_ratio} />}
      {tab === 'lines' && <LinesTab rows={data.lines} />}
      <p className="dx-note">“All paid costs” counts every activity marked Done with an amount, including clearances still in progress. “Posted to projects” counts only costs booked when a clearance is Cleared or an export is Completed. Amounts are in AED. The Excel workbook holds a summary with these insights, the PO/FI/SO roll-up, a free issue sheet, a sheet per attribute and every cost line, all following the filters above.</p>
    </>,
  );
}

function AttributeTab({ groups, dim, setDim, total, onPick }: { groups: Record<Dim, Group[]>; dim: Dim; setDim: (d: Dim) => void; total: number; onPick: (d: Dim, key: string) => void }) {
  const rows = groups[dim] ?? [];
  const { sorted, Th } = useSort<Group>(rows, dim === 'month' ? 'key' : 'amount', dim !== 'month');
  const max = Math.max(1, ...rows.map((r) => r.amount));
  const label = DIMS.find((d) => d[0] === dim)![1];
  return (
    <section className="rp-panel">
      <div className="dx-ct" style={{ flexWrap: 'wrap' }}><h3>Group cost by</h3></div>
      <div className="dx-chips" style={{ padding: 0, border: 0 }}>{DIMS.map(([d, l]) => <button key={d} className={`dx-chip${dim === d ? ' on' : ''}`} onClick={() => setDim(d)}>{l}</button>)}</div>
      <div className="dx-scroll">
        <table className="dx-table">
          <thead><tr><Th id="key">{label}</Th><Th id="amount" r>Total (AED)</Th><th style={{ width: '22%' }}>Share</th><Th id="import" r>Import</Th><Th id="free_issue" r>Free issue</Th><Th id="export" r>Export</Th><Th id="orders" r>Orders</Th><Th id="per_order" r>Avg / order</Th><Th id="lines" r>Lines</Th><Th id="posted" r>Posted</Th></tr></thead>
          <tbody>
            {sorted.map((g) => (
              <tr key={g.key} className={FILTERABLE[dim] ? 'cl' : ''} onClick={() => onPick(dim, g.key)} title={FILTERABLE[dim] ? `Filter the report to ${g.key}` : undefined}>
                <td><b>{dim === 'month' ? ym(g.key) : g.key}</b></td><td className="r"><b>{n0(g.amount)}</b></td>
                <td><div className="rp-share"><div className="dx-track" style={{ display: 'flex' }}><i style={{ position: 'static', width: `${(g.import / max) * 100}%`, background: 'var(--plan)', borderRadius: 0 }} /><i style={{ position: 'static', width: `${(g.free_issue / max) * 100}%`, background: 'var(--fi)', borderRadius: 0 }} /><i style={{ position: 'static', width: `${(g.export / max) * 100}%`, background: 'var(--eff)', borderRadius: 0 }} /></div><span>{pc(g.share, 1)}</span></div></td>
                <td className="r">{n0(g.import)}</td><td className="r">{n0(g.free_issue)}</td><td className="r">{n0(g.export)}</td><td className="r">{g.orders}</td><td className="r">{n0(g.per_order)}</td><td className="r">{g.lines}</td>
                <td className="r">{g.posted >= g.amount - 0.5 ? <span className="dx-pill p-good">All</span> : <span className="dx-pill p-warn">{pc(g.posted / g.amount)}</span>}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={9} className="dx-empty">No costs for these filters.</td></tr>}
          </tbody>
          {rows.length > 0 && <tfoot><tr><td>Total</td><td className="r">{n0(total)}</td><td>100%</td><td className="r">{n0(rows.reduce((s, r) => s + r.import, 0))}</td><td className="r">{n0(rows.reduce((s, r) => s + r.free_issue, 0))}</td><td className="r">{n0(rows.reduce((s, r) => s + r.export, 0))}</td><td /><td /><td className="r">{rows.reduce((s, r) => s + r.lines, 0)}</td><td /></tr></tfoot>}
        </table>
      </div>
    </section>
  );
}

function RollupTab({ rows, lines, ratio }: { rows: Roll[]; lines: Line[]; ratio: number | null }) {
  const nav = useNavigate();
  const [type, setType] = useState<'All' | 'PO' | 'FI' | 'SO'>('All');
  const [open, setOpen] = useState<string | null>(null);
  const flat = useMemo(() => rows.filter((r) => type === 'All' || r.type === type).map((r) => ({ ...r, ...Object.fromEntries(CATS.map((c) => [`c_${c}`, r.cats[c]])) })), [rows, type]);
  const { sorted, Th } = useSort<(typeof flat)[number]>(flat, 'total');
  const usedCats = CATS.filter((c) => rows.some((r) => r.cats[c] > 0));
  const sum = (fn: (r: Roll) => number) => flat.reduce((s, r) => s + fn(r), 0);
  return (
    <section className="rp-panel">
      <div className="dx-ct"><h3>Cost rolled up to each PO and SO</h3><span className="dx-muted">{flat.length} orders · click ▸ to see the cost lines</span></div>
      <div className="dx-chips" style={{ padding: 0, border: 0 }}>{(['All', 'PO', 'FI', 'SO'] as const).map((t) => <button key={t} className={`dx-chip${type === t ? ' on' : ''}`} onClick={() => setType(t)}>{t === 'All' ? 'All orders' : t === 'PO' ? 'Import POs' : t === 'FI' ? 'Free issue' : 'Export SOs'} <b>{t === 'All' ? rows.length : rows.filter((r) => r.type === t).length}</b></button>)}</div>
      <div className="dx-scroll">
        <table className="dx-table rp-roll">
          <thead><tr><th /><Th id="order_number">PO / SO</Th><Th id="partner">Vendor / customer</Th><Th id="project">Project</Th><Th id="incoterm">Inco.</Th><Th id="status">Status</Th>
            <Th id="order_value" r>Order value</Th>{usedCats.map((c) => <Th key={c} id={`c_${c}` as never} r><span className="dx-dot" style={{ background: CAT_C[c] }} />{c}</Th>)}<Th id="total" r>Total cost</Th><Th id="cost_pct" r>% value</Th><Th id="unposted" r>Not posted</Th></tr></thead>
          <tbody>
            {sorted.map((r) => {
              const key = r.type + r.id, isOpen = open === key;
              return (
                <Fragment key={key}>
                  <tr className={`cl${isOpen ? ' open' : ''}`} onClick={() => setOpen(isOpen ? null : key)}>
                    <td className="tg">{isOpen ? '▾' : '▸'}</td>
                    <td><span className={`dx-pill p-${r.type.toLowerCase()}`}>{r.type}</span> <a className="rp-link" onClick={(e) => { e.stopPropagation(); nav(r.type === 'PO' ? `/pos/${r.id}` : r.type === 'FI' ? `/free-issues/${r.id}` : `/sos/${r.id}`); }}><b>{r.order_number}</b></a></td>
                    <td className="ell">{r.partner}</td><td>{r.project}</td><td>{r.incoterm || '—'}</td>
                    <td><span className={`dx-pill ${/Cleared|Completed/.test(r.status) && !/Partially/.test(r.status) ? 'p-good' : 'p-warn'}`}>{r.status}</span></td>
                    <td className="r">{r.order_value === null ? '—' : n0(r.order_value)}</td>
                    {usedCats.map((c) => <td key={c} className="r">{r.cats[c] ? n0(r.cats[c]) : <span className="dx-muted">–</span>}</td>)}
                    <td className="r"><b>{n0(r.total)}</b></td>
                    <td className="r"><span className={`dx-pill ${r.cost_pct !== null && ratio !== null && r.cost_pct > ratio * 1.5 ? 'p-bad' : 'p-n'}`}>{pc(r.cost_pct, 1)}</span></td>
                    <td className="r">{r.unposted > 0 ? <b style={{ color: 'var(--warn)' }}>{n0(r.unposted)}</b> : <span className="dx-muted">–</span>}</td>
                  </tr>
                  {isOpen && (
                    <tr className="sub"><td /><td colSpan={8 + usedCats.length}>
                      <div className="dx-muted" style={{ margin: '2px 0 6px' }}>{r.type !== 'SO' ? `Clearances: ${r.refs.join(', ')}` : `Export activities on ${r.order_number}`} · {r.lines} cost lines · paid {fmtDate(r.first)}{r.first !== r.last ? ` to ${fmtDate(r.last)}` : ''}{r.officer ? ` · LO ${r.officer}` : ''}</div>
                      <table className="dx-table rp-sub"><thead><tr><th>Paid on</th><th>Ref</th><th>Consignment</th><th>Activity</th><th>Payment account</th><th>Reference</th><th className="r">Amount</th><th>Posted</th></tr></thead>
                        <tbody>{lines.filter((l) => l.source === r.type && l.order_id === r.id).map((l) => (
                          <tr key={l.id}><td>{fmtDate(l.date)}</td><td>{l.ref}</td><td>{l.consignment ? `C${l.consignment}` : '—'}</td><td><span className="dx-dot" style={{ background: CAT_C[l.category] }} />{l.activity}</td><td>{l.account}</td><td>{l.reference || '—'}</td><td className="r"><b>{n0(l.amount)}</b></td><td>{l.posted ? 'Yes' : <span style={{ color: 'var(--warn)' }}>Not yet</span>}</td></tr>
                        ))}</tbody></table>
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
            {!flat.length && <tr><td colSpan={12} className="dx-empty">No orders with cost for these filters.</td></tr>}
          </tbody>
          {flat.length > 0 && <tfoot><tr><td /><td>Total · {flat.length} orders</td><td /><td /><td /><td /><td className="r">{n0(sum((r) => r.order_value ?? 0))}</td>
            {usedCats.map((c) => <td key={c} className="r">{n0(sum((r) => r.cats[c]))}</td>)}<td className="r">{n0(sum((r) => r.total))}</td><td className="r">{pc(ratio, 1)}</td><td className="r">{n0(sum((r) => r.unposted))}</td></tr></tfoot>}
        </table>
      </div>
    </section>
  );
}

function LinesTab({ rows }: { rows: Line[] }) {
  const nav = useNavigate();
  const { sorted, Th } = useSort<Line>(rows, 'date');
  const [page, setPage] = useState(0);
  const per = 25, pages = Math.max(1, Math.ceil(rows.length / per));
  const view = sorted.slice(page * per, page * per + per);
  return (
    <section className="rp-panel">
      <div className="dx-ct"><h3>Every cost line</h3><span className="dx-muted">{rows.length} lines · AED {n0(rows.reduce((s, l) => s + l.amount, 0))}</span></div>
      <div className="dx-scroll">
        <table className="dx-table">
          <thead><tr><Th id="date">Paid on</Th><Th id="direction">Dir.</Th><Th id="order_number">PO / FI / SO</Th><Th id="partner">Vendor / customer</Th><Th id="project">Project</Th><Th id="ref">Ref</Th><Th id="category">Category</Th><Th id="activity">Activity</Th><Th id="account">Payment account</Th><Th id="reference">Reference</Th><Th id="amount" r>Amount</Th><Th id="posted">Posted</Th></tr></thead>
          <tbody>{view.map((l) => (
            <tr key={l.id} className="cl" onClick={() => nav(l.direction === 'IMPORT' ? `/clearances/${l.ref_id}` : `/sos/${l.order_id}`)}>
              <td>{fmtDate(l.date)}</td><td><span className={`dx-pill p-${l.source.toLowerCase()}`}>{l.source === 'FI' ? 'FI' : l.direction === 'IMPORT' ? 'IMP' : 'EXP'}</span></td>
              <td><b>{l.order_number}</b>{l.consignment ? <span className="dx-muted"> · C{l.consignment}</span> : ''}</td><td className="ell">{l.partner}</td><td>{l.project}</td><td>{l.ref}</td>
              <td><span className="dx-dot" style={{ background: CAT_C[l.category] }} />{l.category}</td><td>{l.activity}</td><td>{l.account}</td><td>{l.reference || '—'}</td>
              <td className="r"><b>{n0(l.amount)}</b></td><td>{l.posted ? 'Yes' : <span style={{ color: 'var(--warn)' }}>Not yet</span>}</td>
            </tr>))}
            {!rows.length && <tr><td colSpan={12} className="dx-empty">No cost lines for these filters.</td></tr>}
          </tbody>
        </table>
      </div>
      {pages > 1 && <div className="rp-pager"><button className="dx-chip" disabled={page === 0} onClick={() => setPage(page - 1)}>← Previous</button><span className="dx-muted">Page {page + 1} of {pages}</span><button className="dx-chip" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next →</button></div>}
    </section>
  );
}

const FI_ST_C: Record<string, string> = { 'Not Started': 'var(--neutral)', 'In Progress': 'var(--prog)', 'Partially Cleared': 'var(--warn)', Cleared: 'var(--good)' };

/** Free issue material: every keyed-in line, its clearance progress and what it costs Fabtech to clear goods it did not buy. */
function FreeIssueTab({ fi, total, onPick }: { fi: FISection; total: number; onPick: (d: Dim, key: string) => void }) {
  const nav = useNavigate();
  const { sorted, Th } = useSort(fi.rows, 'cost');
  const st = Math.max(1, fi.status.reduce((t, x) => t + x.count, 0));
  const withCost = fi.rows.filter((x) => x.cost > 0);
  const aedRows = fi.rows.filter((x) => x.cost_pct !== null);
  const ratio = aedRows.length ? aedRows.reduce((t, x) => t + x.cost, 0) / aedRows.reduce((t, x) => t + x.invoice_amount, 0) : null;
  return (
    <div className="rp-grid" style={{ '--acc': 'var(--fi)' } as CSSProperties}>
      <Panel span={4} title="Lines and progress" sub={`${fi.lines} lines`}>
        <div className="dx-tiles two" style={{ marginBottom: 12 }}>
          <div className="dx-tile"><div className="v">{fi.lines}</div><div className="l">free issue lines</div></div>
          <div className="dx-tile"><div className="v">{fi.consignments}</div><div className="l">consignments · {fi.partial} split lines</div></div>
          <div className="dx-tile"><div className="v">{fi.clearances}</div><div className="l">clearances opened</div></div>
          <div className="dx-tile"><div className="v">{fi.avg_days_to_clear ?? '—'}</div><div className="l">avg days to clear</div></div>
        </div>
        <div className="dx-stack" aria-label="Lines by clearance status">{fi.status.map((x) => x.count ? <span key={x.status} title={`${x.status}: ${x.count}`} style={{ width: `${(x.count / st) * 100}%`, background: FI_ST_C[x.status] }} /> : null)}</div>
        <ul className="dx-list">{fi.status.map((x) => <li key={x.status}><div className="n"><span className="dx-dot" style={{ background: FI_ST_C[x.status] }} />{x.status}</div><b className="num">{x.count}</b></li>)}</ul>
      </Panel>
      <Panel span={4} title="Cost to clear" sub={total ? `${pc(fi.cost / total)} of all logistics cost` : undefined}>
        <div className="dx-tiles two" style={{ marginBottom: 12 }}>
          <div className="dx-tile"><div className="v" style={{ color: 'var(--fi)' }}>{aedK(fi.cost)}</div><div className="l">clearance cost</div></div>
          <div className="dx-tile"><div className="v">{withCost.length ? aedK(fi.cost / withCost.length) : '—'}</div><div className="l">avg per line with cost</div></div>
          <div className="dx-tile"><div className="v">{pc(ratio, 1)}</div><div className="l">of customer invoice (AED lines)</div></div>
          <div className="dx-tile"><div className="v" style={{ fontSize: 15 }}>{fi.value.map((v) => `${v.currency} ${k(v.amount)}`).join(' · ') || '—'}</div><div className="l">invoice value handled</div></div>
        </div>
        <div className="dx-ct"><h3>By cost category</h3></div>
        <HBars rows={fi.by_category} split={false} limit={5} />
      </Panel>
      <Panel span={4} title="By customer" right={<span className="dx-muted">click to filter</span>}>
        <HBars rows={fi.by_customer} split={false} onPick={(key) => onPick('partner', key)} limit={5} />
        <div className="dx-ct" style={{ marginTop: 10 }}><h3>By project</h3></div>
        <HBars rows={fi.by_project} split={false} onPick={(key) => onPick('project', key)} limit={4} />
      </Panel>
      <section className="rp-panel" style={{ gridColumn: 'span 12' }}>
        <div className="dx-ct"><h3>Free issue lines<span className="dx-muted" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}> · FI no. → consignments → CLR refs → cost</span></h3></div>
        <div style={{ overflowX: 'auto' }}>
          <table className="dx-table">
            <thead><tr><Th id="fi_number">FI no.</Th><Th id="customer">Customer / project</Th><Th id="agent">Agent</Th><Th id="invoice_amount" r>Invoice</Th><Th id="consignments" r>Consignments</Th><th>Clearances</th><Th id="status">Status</Th><Th id="cost" r>Cost (AED)</Th><Th id="cost_pct" r>% of invoice</Th></tr></thead>
            <tbody>{sorted.map((x) => (
              <tr key={x.id} className="cl" onClick={() => nav(`/free-issues/${x.id}`)}>
                <td><span className="dx-pill p-fi">FI</span> <b>{x.fi_number}</b></td><td className="ell">{x.customer}<div className="dx-muted">{x.project}</div></td><td className="ell">{x.agent || '—'}</td>
                <td className="r">{x.currency} {n0(x.invoice_amount)}<div className="dx-muted">{x.invoice_ref}</div></td>
                <td className="r">{x.consignments || 'whole'}</td>
                <td className="dx-muted">{x.refs.length ? x.refs.join(', ') : x.clearances ? `${x.clearances} open` : '—'}</td>
                <td><span className="dx-pill p-n" style={{ color: FI_ST_C[x.status] }}>{x.status}</span></td>
                <td className="r"><b>{x.cost ? n0(x.cost) : '—'}</b></td><td className="r">{pc(x.cost_pct, 1)}</td>
              </tr>))}
              {sorted.length === 0 && <tr><td colSpan={9} className="dx-empty">No free issue lines match the filters.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
