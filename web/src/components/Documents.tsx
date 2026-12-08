import { useState } from 'react';
import { api, fileUrl } from '../api';
import type { Doc } from '../types';
import { Badge, fmtDate, useAction } from './ui';

/** Required shipping documents with their upload state, plus upload of any document type. */
export function Documents<T>({ owner, required, docs, canUpload, onChange }: {
  owner: string; // e.g. /pos/3
  required: string[];
  docs: Doc[];
  canUpload: boolean;
  onChange: (updated: T) => void;
}) {
  const [docType, setDocType] = useState(required[0]);
  const { busy, run } = useAction();
  const types = [...new Set([...required, ...docs.map((d) => d.doc_type), 'Other'])];

  const upload = async (file: File) => {
    const fd = new FormData();
    fd.append('doc_type', docType);
    fd.append('file', file);
    const r = await run(() => api.post<T>(`${owner}/documents`, fd), `✓ ${docType} uploaded`);
    if (r) onChange(r);
  };

  return (
    <div className="card" style={{ marginBottom: 0 }}>
      {types.filter((t) => t !== 'Other' || docs.some((d) => d.doc_type === 'Other')).map((t) => {
        const files = docs.filter((d) => d.doc_type === t);
        return (
          <div className="doc-row" key={t}>
            <span><i className="ti ti-file muted" style={{ marginRight: 6 }} />{t}</span>
            <span className="row">
              {files.map((f) => (
                <a key={f.id} href={fileUrl(f.file_id)} target="_blank" rel="noreferrer" className="small" style={{ color: 'var(--accent)' }} title={`Uploaded ${fmtDate(f.created_at)}`}>
                  {f.original_name}
                </a>
              ))}
              {files.length ? <Badge c="bs">Uploaded</Badge> : <Badge c="bw">Pending</Badge>}
            </span>
          </div>
        );
      })}
      {canUpload && (
        <div className="row" style={{ marginTop: 12 }}>
          <select className="fi" style={{ width: 220 }} value={docType} onChange={(e) => setDocType(e.target.value)}>
            {types.map((t) => <option key={t}>{t}</option>)}
          </select>
          <label className="btn btn-sm" style={{ opacity: busy ? 0.6 : 1 }}>
            <i className="ti ti-upload" />{busy ? 'Uploading…' : 'Upload document'}
            <input type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv,.doc,.docx" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          </label>
        </div>
      )}
    </div>
  );
}
