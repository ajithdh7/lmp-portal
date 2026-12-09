import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';

// ---------- formatting ----------
export const aed = (n: number | null | undefined) => `AED ${Number(n ?? 0).toLocaleString('en-AE', { maximumFractionDigits: 2 })}`;
export const aedShort = (n: number) => (n >= 1000 ? `AED ${(n / 1000).toLocaleString('en-AE', { maximumFractionDigits: 1 })}K` : aed(n));
export const fmtDate = (d: string | null | undefined) =>
  d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
export const fmtDateTime = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

// ---------- badges ----------
export function Badge({ c, icon, children }: { c: string; icon?: string; children: ReactNode }) {
  return <span className={`bdg ${c}`}>{icon && <i className={`ti ${icon}`} />} {children}</span>;
}
export function ShipBadge({ s }: { s: string }) {
  if (s === 'Arrived') return <Badge c="bs" icon="ti-circle-check">Arrived</Badge>;
  if (s === 'Partial') return <Badge c="bp" icon="ti-git-branch">Partial</Badge>;
  if (s === 'In Transit') return <Badge c="ba" icon="ti-ship">In Transit</Badge>;
  return <Badge c="bn">{s}</Badge>;
}
export function StatusBadge({ s }: { s: string }) {
  if (s === 'Cleared' || s === 'Completed') return <Badge c="bs" icon="ti-circle-check">{s}</Badge>;
  if (s === 'In Progress') return <Badge c="bw" icon="ti-loader">{s}</Badge>;
  if (s === 'Partially Cleared' || s === 'Partially Completed') return <Badge c="bp" icon="ti-git-branch">{s}</Badge>;
  return <Badge c="bn">{s}</Badge>;
}
export function DaysLeft({ d }: { d: number | null }) {
  if (d === null) return <Badge c="bn">No date</Badge>;
  if (d < 0) return <Badge c="bd">{-d}d overdue</Badge>;
  return <Badge c={d <= 5 ? 'bd' : d <= 10 ? 'bw' : 'bs'}>{d}d left</Badge>;
}
export function ActBadge({ s }: { s: string }) {
  if (s === 'done') return <Badge c="bs" icon="ti-check">Done</Badge>;
  if (s === 'na') return <Badge c="bn">N/A</Badge>;
  return <Badge c="bw" icon="ti-clock">Pending</Badge>;
}

export function Progress({ value, width }: { value: number; width?: number }) {
  return (
    <div className="pb" style={{ width }}>
      <div className={`pf ${value === 100 ? 'g' : ''}`} style={{ width: `${value}%` }} />
    </div>
  );
}

export function Kpi({ label, value, sub, tone = '', color }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string; color?: string }) {
  return (
    <div className={`kpi ${tone}`}>
      <div className="kl">{label}</div>
      <div className="kv" style={{ color }}>{value}</div>
      {sub && <div className="ks">{sub}</div>}
    </div>
  );
}

export function Alert({ tone, icon, children }: { tone: 'a' | 'w' | 's' | 'p' | 'd'; icon: string; children: ReactNode }) {
  return <div className={`al al-${tone}`}><i className={`ti ${icon}`} /><div>{children}</div></div>;
}

// ---------- page chrome ----------
const TopbarCtx = createContext<{ setTitle: (t: string) => void; setActions: (n: ReactNode) => void }>(null!);
export const TopbarProvider = TopbarCtx.Provider;

/** Sets the page title and the topbar's action buttons for the current page. */
export function usePage(title: string, actions: ReactNode = null, deps: unknown[] = []) {
  const ctx = useContext(TopbarCtx);
  useEffect(() => {
    ctx.setTitle(title);
    document.title = `${title} — LMP Portal`;
  }, [title]);
  useEffect(() => {
    ctx.setActions(actions);
    return () => ctx.setActions(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

// ---------- toasts ----------
const ToastCtx = createContext<(msg: string, err?: boolean) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ msg: string; err: boolean } | null>(null);
  const timer = useRef<number>(0);
  const show = useCallback((msg: string, err = false) => {
    setT({ msg, err });
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setT(null), err ? 5000 : 2800);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {t && <div className={`toast ${t.err ? 'err' : ''}`}>{t.msg}</div>}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------- data loading ----------
export function useApi<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!url) return;
    setLoading(true);
    try {
      setData(await api.get<T>(url));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [url]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, setData, error, loading, reload: load };
}

/** Wraps an action: shows a toast on error, disables while running. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, success?: string | ((r: T) => string)) => {
      setBusy(true);
      try {
        const r = await fn();
        if (success) toast(typeof success === 'function' ? success(r) : success);
        return r;
      } catch (e) {
        toast((e as Error).message, true);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}

export function Loading({ error }: { error?: string | null }) {
  if (error) return <Alert tone="d" icon="ti-alert-triangle">{error}</Alert>;
  return <div className="empty"><i className="ti ti-loader" /> Loading…</div>;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-label={title}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div><label className="fl">{label}</label>{children}</div>;
}
