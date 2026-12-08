import { useState, type FormEvent } from 'react';
import logo from '../assets/logo.png';
import { useAuth } from '../auth';

export function Login() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(email, password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <div className="login-l">
        <div style={{ position: 'absolute', width: 400, height: 400, borderRadius: '50%', background: 'rgba(255,255,255,.04)', top: -120, right: -80 }} />
        <div style={{ position: 'absolute', width: 250, height: 250, borderRadius: '50%', background: 'rgba(255,255,255,.03)', bottom: 60, left: -70 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, position: 'relative' }}>
          <img src={logo} alt="Fabtech logo" style={{ width: 56, height: 56, objectFit: 'contain', filter: 'brightness(0) invert(1)' }} />
          <div>
            <div style={{ fontSize: 17, fontWeight: 700, color: '#fff' }}>Fabtech Engineering LLC</div>
            <div style={{ fontSize: 10, color: 'rgba(255,255,255,.4)', textTransform: 'uppercase', letterSpacing: '.1em', marginTop: 3 }}>Logistics Management Portal</div>
          </div>
        </div>
        <div style={{ position: 'relative' }}>
          <h2 style={{ fontSize: 28, fontWeight: 700, color: '#fff', lineHeight: 1.35, marginBottom: 14 }}>Manage your supply chain with precision</h2>
          <p style={{ fontSize: 14, color: 'rgba(255,255,255,.55)', lineHeight: 1.75, maxWidth: 340 }}>
            Track full and partial shipments, convert arrivals to clearance, manage 6-step customs activities, and streamline export — all in one platform.
          </p>
          <div style={{ display: 'flex', gap: 24, marginTop: 32 }}>
            {[['End-to-end', 'PO to Cleared workflow'], ['Partial', 'Multi-consignment tracking'], ['Multi-role', 'Admin, Customs, Logistics, Finance']].map(([n, l]) => (
              <div key={n} style={{ borderLeft: '2px solid #60a5fa', paddingLeft: 14 }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: '#fff' }}>{n}</div>
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,.4)', marginTop: 3 }}>{l}</div>
              </div>
            ))}
          </div>
        </div>
        <div style={{ fontSize: 11, color: 'rgba(255,255,255,.25)', position: 'relative' }}>© {new Date().getFullYear()} Fabtech Engineering LLC · Sharjah, UAE</div>
      </div>
      <form className="login-r" onSubmit={submit}>
        <h3 style={{ fontSize: 22, fontWeight: 700, color: 'var(--navy)', marginBottom: 6 }}>Sign in to your account</h3>
        <p style={{ fontSize: 13, color: 'var(--text3)', marginBottom: 28 }}>Use the email and password your administrator gave you.</p>
        {error && <div className="al al-d"><i className="ti ti-alert-triangle" /><div>{error}</div></div>}
        <div style={{ marginBottom: 14 }}>
          <label className="fl" htmlFor="email">Email address</label>
          <input className="fi" id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} style={{ padding: '10px 14px', fontSize: 13 }} />
        </div>
        <div style={{ marginBottom: 22 }}>
          <label className="fl" htmlFor="pw">Password</label>
          <input className="fi" id="pw" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} style={{ padding: '10px 14px', fontSize: 13 }} />
        </div>
        <button disabled={busy} style={{ width: '100%', padding: 12, fontSize: 14, fontWeight: 600, border: 'none', borderRadius: 8, cursor: 'pointer', color: '#fff', background: 'var(--navy)', fontFamily: 'inherit' }}>
          {busy ? 'Signing in…' : 'Sign in →'}
        </button>
        <div style={{ textAlign: 'center', marginTop: 24, fontSize: 12, color: 'var(--text4)', lineHeight: 1.9 }}>
          Need access? Contact your system administrator.<br />Fabtech Engineering LLC · Sharjah, UAE
        </div>
      </form>
    </div>
  );
}
