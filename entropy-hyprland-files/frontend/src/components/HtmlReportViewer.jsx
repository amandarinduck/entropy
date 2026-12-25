import React, { useMemo } from 'react';
import { Download, ExternalLink, Shield } from 'lucide-react';

const REPORT_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; connect-src \'none\'; img-src data: blob:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'">';

function withReportCsp(rawHtml) {
  if (!rawHtml) return '';
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (match) => `${match}\n${REPORT_CSP_META}`);
  }
  return `<!doctype html><html><head>${REPORT_CSP_META}</head><body>${rawHtml}</body></html>`;
}

export default function HtmlReportViewer({ artifact, data }) {
  const srcDoc = useMemo(() => (typeof data?.html === 'string' ? withReportCsp(data.html) : null), [data?.html]);
  const downloadUrl = data?.download_url || `${data?.url}?download=1`;

  return (
    <div className="wb-card" style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%', minHeight: 420 }}>
      <div className="panel-head" style={{ background: 'var(--bg-subtle)', flexShrink: 0 }}>
        <div className="inline-row">
          <strong style={{ fontSize: 13 }}>{artifact.name}</strong>
          <span className="badge badge-teal"><Shield size={10} /> Sandboxed Report</span>
        </div>
        <div className="inline-row">
          <a className="btn btn-sm" href={data.url} target="_blank" rel="noreferrer">
            <ExternalLink size={12} /> Open in Tab
          </a>
          <a className="btn btn-sm" href={downloadUrl} download={artifact.name}>
            <Download size={12} /> Download
          </a>
        </div>
      </div>
      <iframe
        key={artifact.id}
        title={artifact.name}
        src={srcDoc === null ? data.url : undefined}
        srcDoc={srcDoc !== null ? srcDoc : undefined}
        sandbox="allow-scripts"
        style={{ width: '100%', flex: 1, minHeight: 380, border: 'none', display: 'block', background: '#fff' }}
      />
    </div>
  );
}

