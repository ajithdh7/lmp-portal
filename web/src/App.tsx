import { Navigate, Route, Routes, useLocation } from 'react-router';
import { useAuth } from './auth';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import { ClearanceDetail } from './pages/ClearanceDetail';
import { ClearanceList } from './pages/ClearanceList';
import { Dashboard } from './pages/Dashboard';
import { ExportActivities } from './pages/ExportActivities';
import { Login } from './pages/Login';
import { PODetail } from './pages/PODetail';
import { POList } from './pages/POList';
import { Reports } from './pages/Reports';
import { Settings } from './pages/Settings';
import { SODetail } from './pages/SODetail';
import { SOList } from './pages/SOList';
import { SupplierPortal } from './pages/SupplierPortal';
import { CustomerPortal } from './pages/CustomerPortal';
import { Upload } from './pages/Upload';
import { FIDetail, FIList } from './pages/FreeIssue';

export function App() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  // Public page for suppliers: works without an LMP account.
  if (loc.pathname.startsWith('/supplier/')) return <SupplierPortal token={loc.pathname.split('/')[2] ?? ''} />;
  if (loc.pathname.startsWith('/customer/')) return <CustomerPortal token={loc.pathname.split('/')[2] ?? ''} />;
  if (loading) return <Loading />;
  if (!me) return <Login />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="upload" element={<Upload />} />
        <Route path="pos" element={<POList />} />
        <Route path="pos/:id" element={<PODetail />} />
        <Route path="clearances" element={<ClearanceList />} />
        <Route path="clearances/:id" element={<ClearanceDetail />} />
        <Route path="free-issues" element={<FIList />} />
        <Route path="free-issues/:id" element={<FIDetail />} />
        <Route path="sos" element={<SOList />} />
        <Route path="sos/:id" element={<SODetail />} />
        <Route path="export-activities" element={<ExportActivities />} />
        <Route path="export-activities/:id" element={<ExportActivities />} />
        <Route path="reports" element={<Reports />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
