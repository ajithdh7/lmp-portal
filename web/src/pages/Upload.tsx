import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { Alert, Badge, fmtDateTime, Kpi, Loading, useAction, useApi, usePage } from '../components/ui';

interface UploadRow { id: number; file_name: string; file_type: 'PO' | 'SO'; uploaded_at: string; uploaded_by_name: string; import_count: number; export_count: number; local_count: number; partial_count: number; skipped: { number: string; reason: string }[]; status: string }
interface UploadResult {
  upload: UploadRow; created: number; updated: number;
  documents: { number: string; partner: string; partial: boolean; consignments: number }[];
  local: string[]; skipped: { number: string; reason: string }[];
}

export function Upload() {
  usePage('Upload PO / SO');
  const { can } = useAuth();
  const nav = useNavigate();
  const [type, setType] = useState<'PO' | 'SO'>('PO');
  const [drag, setDrag] = useState(false);
  const [result, setResult] = useState<UploadResult | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const history = useApi<UploadRow[]>('/uploads');
  const { busy, run } = useAction();

  const send = async (file: File) => {
    const fd = new FormData();
    fd.append('type', type);
    fd.append('file', file);
    const r = await run(() => api.post<UploadResult>('/uploads', fd), (r) => `✓ ${r.upload.file_name} processed`);
    if (r) {
      setResult(r);
      history.reload();
    }
    if (input.current) input.current.value = '';
  };

  const allowed = can('upload:create');

  return (
    <>
      <div className="card">
        <div className="ct" style={{ marginBottom: 8 }}>Upload PO / SO file</div>
        <p className="muted" style={{ fontSize: 12, marginBottom: 16, lineHeight: 1.6 }}>
          Upload a CSV or Excel (.xlsx) export from SAP Business One. Documents are classified as Import, Export or Local using the
          tax code mappings in Settings (a <code>U_LMPType</code> UDF column overrides it). Several rows with the same document number, or a
          consignment column, are read as a partial shipment. Re-uploading a document updates it and keeps the shipment and clearance work done so far.
        </p>
        <div className="row" style={{ marginBottom: 16 }}>
          <button className={`btn btn-sm ${type === 'PO' ? 'btn-p' : ''}`} onClick={() => setType('PO')}>Import PO file</button>
          <button className={`btn btn-sm ${type === 'SO' ? 'btn-p' : ''}`} onClick={() => setType('SO')}>Export SO file</button>
          <a className="btn btn-sm" href={`/api/uploads/template/${type}`} style={{ marginLeft: 'auto' }}><i className="ti ti-download" />Download {type} template</a>
        </div>
        {!allowed ? (
          <Alert tone="w" icon="ti-lock">Only Admin and Logistics Officer roles can upload SAP files.</Alert>
        ) : (
          <label
            className={`upload-zone ${drag ? 'drag' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) send(f); }}
          >
            <input ref={input} type="file" accept=".csv,.xlsx" hidden onChange={(e) => e.target.files?.[0] && send(e.target.files[0])} />
            <i className={`ti ${busy ? 'ti-loader' : 'ti-cloud-upload'}`} style={{ fontSize: 36, color: 'var(--text4)', display: 'block', marginBottom: 10 }} />
            <div style={{ fontWeight: 600, marginBottom: 4, color: 'var(--text2)' }}>{busy ? 'Processing…' : `Drop your ${type} file here or click to browse`}</div>
            <div className="small" style={{ color: 'var(--text4)' }}>Supports .xlsx and .csv — max 10 MB</div>
          </label>
        )}

        {result && (
          <div style={{ marginTop: 14 }}>
            <Alert tone="s" icon="ti-circle-check">
              File processed — {result.documents.length} {type === 'PO' ? 'Import POs' : 'Export SOs'} ({result.created} new, {result.updated} updated),{' '}
              {result.documents.filter((d) => d.partial).length} with partial shipments, {result.local.length} Local (excluded).{' '}
              <span className="lnk" onClick={() => nav(type === 'PO' ? '/pos' : '/sos')}>Open the {type} queue →</span>
            </Alert>
            {result.skipped.length > 0 && (
              <Alert tone="w" icon="ti-alert-triangle">
                <strong>{result.skipped.length} skipped:</strong>{' '}
                {result.skipped.map((s) => `${s.number} (${s.reason})`).join('; ')}
              </Alert>
            )}
            <div className="kgrid" style={{ marginTop: 10 }}>
              <Kpi label={type === 'PO' ? 'Import POs' : 'Export SOs'} value={result.documents.length} />
              <Kpi label="Partial shipments" tone="warn" color="var(--warning)" value={result.documents.filter((d) => d.partial).length} />
              <Kpi label="Local / excluded" value={result.local.length} />
              <Kpi label="Skipped" tone={result.skipped.length ? 'warn' : ''} value={result.skipped.length} />
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="ch"><div className="ct">Upload history</div></div>
        {!history.data ? <Loading error={history.error} /> : (
          <table>
            <thead><tr><th>File name</th><th>Type</th><th>Uploaded</th><th>By</th><th>Import</th><th>Partial</th><th>Export</th><th>Local</th><th>Skipped</th><th>Status</th></tr></thead>
            <tbody>
              {history.data.map((u) => (
                <tr key={u.id}>
                  <td style={{ fontWeight: 500 }}>{u.file_name}</td>
                  <td><Badge c="bn">{u.file_type}</Badge></td>
                  <td className="muted">{fmtDateTime(u.uploaded_at)}</td>
                  <td>{u.uploaded_by_name}</td>
                  <td>{u.import_count}</td>
                  <td><Badge c="bp" icon="ti-git-branch">{u.partial_count}</Badge></td>
                  <td>{u.export_count}</td>
                  <td>{u.local_count}</td>
                  <td title={u.skipped.map((s) => `${s.number}: ${s.reason}`).join('\n')}>{u.skipped.length}</td>
                  <td><Badge c="bs" icon="ti-check">{u.status}</Badge></td>
                </tr>
              ))}
              {history.data.length === 0 && <tr><td colSpan={10} className="empty">No uploads yet.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
