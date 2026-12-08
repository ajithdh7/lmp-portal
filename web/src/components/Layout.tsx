import { useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import logo from '../assets/logo.png';
import { useAuth } from '../auth';
import type { Permission } from '../types';
import { TopbarProvider } from './ui';

const NAV: { sec: string; items: { to: string; icon: string; label: string; perm?: Permission; match?: string[] }[] }[] = [
  { sec: 'Overview', items: [
    { to: '/', icon: 'ti-layout-dashboard', label: 'Dashboard' },
    { to: '/upload', icon: 'ti-upload', label: 'Upload PO / SO' },
  ] },
  { sec: 'Import', items: [
    { to: '/pos', icon: 'ti-package-import', label: 'PO queue' },
    { to: '/clearances', icon: 'ti-file-check', label: 'Clearance' },
  ] },
  { sec: 'Export', items: [
    { to: '/sos', icon: 'ti-package-export', label: 'SO queue' },
    { to: '/export-activities', icon: 'ti-clipboard-list', label: 'Export activities' },
  ] },
  { sec: 'Finance & Admin', items: [
    { to: '/reports', icon: 'ti-chart-bar', label: 'Reports', perm: 'reports:view' },
    { to: '/settings', icon: 'ti-settings', label: 'Settings' },
  ] },
];

export function Layout() {
  const { me, logout, can } = useAuth();
  const [title, setTitle] = useState('');
  const [actions, setActions] = useState<ReactNode>(null);
  const loc = useLocation();

  return (
    <div className="app">
      <nav className="sb">
        <div className="sb-head">
          <img className="sb-logo" src={logo} alt="Fabtech Engineering LLC logo" />
          <div><div className="sb-co">Fabtech Engineering</div><div className="sb-sub">LMP Portal</div></div>
        </div>
        {NAV.map((s) => (
          <div className="nav-sec" key={s.sec}>
            <div className="nlbl">{s.sec}</div>
            {s.items.filter((it) => !it.perm || can(it.perm)).map((it) => (
              <NavLink key={it.to} to={it.to} end={it.to === '/'}
                className={({ isActive }) => `ni${isActive || (it.to !== '/' && loc.pathname.startsWith(it.to)) ? ' active' : ''}`}>
                <i className={`ti ${it.icon}`} /><span>{it.label}</span>
              </NavLink>
            ))}
          </div>
        ))}
        <div className="sb-user">
          <div className="av">{(me?.name ?? 'U').slice(0, 2).toUpperCase()}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{me?.name}</div>
            <div style={{ fontSize: 10, color: 'rgba(255,255,255,.4)' }}>{me?.roleLabel}</div>
          </div>
          <button onClick={logout} title="Sign out"
            style={{ background: 'none', border: '1px solid rgba(255,255,255,.2)', color: 'rgba(255,255,255,.6)', borderRadius: 8, padding: '4px 8px', cursor: 'pointer' }}>
            <i className="ti ti-logout" />
          </button>
        </div>
      </nav>
      <div className="main">
        <div className="topbar"><h2>{title}</h2><div className="ta">{actions}</div></div>
        <div className="pg">
          <TopbarProvider value={{ setTitle, setActions }}>
            <Outlet />
          </TopbarProvider>
        </div>
      </div>
    </div>
  );
}
