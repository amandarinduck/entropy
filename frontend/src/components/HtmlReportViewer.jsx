import React from 'react';
import { Shield } from 'lucide-react';

export default function HtmlReportViewer({ artifact, data }) {
  return (
    <div className="wb-card" style={{ padding: 0, overflow: 'hidden' }}>
      <div className="panel-head" style={{ background: 'var(--bg-subtle)' }}>
        <div className="inline-row">
          <strong style={{ fontSize: 13 }}>{artifact.name}</strong>
          <span className="badge badge-teal"><Shield size={10} /> Sandboxed Report</span>
        </div>
        <a className="btn btn-sm" href={data.url} target="_blank" rel="noreferrer">Open Raw</a>
      </div>
      <iframe
        title={artifact.name}
        src={data.url}
        sandbox="allow-scripts"
        style={{ width: '100%', height: 560, border: 'none', display: 'block', background: '#fff' }}
      />
    </div>
  );
}
