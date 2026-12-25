import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, RefreshCw, AlertCircle, CheckCircle2 } from 'lucide-react';

const BUILTIN_GENOMES = [
  { id: 'hg38', label: 'Human (hg38)' },
  { id: 'hg19', label: 'Human (hg19)' },
  { id: 'mm10', label: 'Mouse (mm10)' },
  { id: 'dm6', label: 'Drosophila (dm6)' },
  { id: 'sacCer3', label: 'Yeast (sacCer3)' },
];

export default function IgvAlignmentViewer({ artifact, data, onRunPlugin }) {
  const containerRef = useRef(null);
  const browserRef = useRef(null);
  const refs = data.references || [];

  const [selectedRef, setSelectedRef] = useState(() => (refs.length ? `local:${refs[0].id}` : 'hg38'));
  const [locus, setLocus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const initBrowser = async () => {
    if (!containerRef.current) return;
    setLoading(true);
    setError('');
    try {
      const igvMod = await import('igv');
      const igv = igvMod.default || igvMod;

      if (browserRef.current && igv.removeBrowser) {
        igv.removeBrowser(browserRef.current);
        browserRef.current = null;
      }
      containerRef.current.innerHTML = '';

      const fmt = (data.format || artifact.artifact_type || 'bam').toLowerCase();
      const trackType = fmt === 'vcf' ? 'variant' : fmt === 'gff3' || fmt === 'gtf' || fmt === 'bed' ? 'annotation' : 'alignment';

      const track = {
        name: artifact.name,
        type: trackType,
        format: fmt,
        url: data.data_url,
      };
      if (data.has_index && data.index_url) {
        track.indexURL = data.index_url;
      } else {
        track.indexed = false;
      }

      const opts = { tracks: [track] };
      if (locus.trim()) opts.locus = locus.trim();

      if (selectedRef.startsWith('local:')) {
        const refId = selectedRef.slice(6);
        const refObj = refs.find((r) => r.id === refId);
        if (refObj) {
          opts.reference = {
            id: refObj.name,
            name: refObj.name,
            fastaURL: refObj.data_url,
            indexed: Boolean(refObj.has_index),
            ...(refObj.has_index ? { indexURL: refObj.index_url } : {}),
          };
        }
      } else {
        opts.genome = selectedRef;
      }

      browserRef.current = await igv.createBrowser(containerRef.current, opts);
    } catch (err) {
      setError(err?.message || 'Failed to initialize embedded igv.js track viewer.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    initBrowser();
    return () => {
      import('igv')
        .then((m) => {
          const igv = m.default || m;
          if (browserRef.current && igv.removeBrowser) {
            igv.removeBrowser(browserRef.current);
            browserRef.current = null;
          }
        })
        .catch(() => {});
    };
  }, [artifact.id, selectedRef]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title">{artifact.name}</h2>
          <p className="wb-card-sub">
            Embedded <strong>igv.js</strong> genome &amp; alignment track viewer (MIT) · HTTP Range streaming
          </p>
        </div>
        <div className="inline-row">
          <span className={`badge ${data.has_index ? 'badge-green' : 'badge-amber'}`}>
            {data.has_index ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
            {data.has_index ? 'Indexed (.bai/.crai/.tbi)' : 'No companion index'}
          </span>
          <button
            className="btn btn-sm"
            onClick={() => onRunPlugin('external-igv', { file: [artifact.id] })}
          >
            <ExternalLink size={12} /> Open in IGV Desktop
          </button>
        </div>
      </div>

      <div className="inline-row" style={{ marginBottom: 12 }}>
        <select
          className="select"
          style={{ maxWidth: 230 }}
          value={selectedRef}
          onChange={(e) => setSelectedRef(e.target.value)}
        >
          {refs.length > 0 && (
            <optgroup label="Project FASTA References">
              {refs.map((r) => (
                <option key={r.id} value={`local:${r.id}`}>
                  {r.name} {r.has_index ? '(indexed)' : ''}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Built-in Reference Genomes">
            {BUILTIN_GENOMES.map((g) => (
              <option key={g.id} value={g.id}>{g.label}</option>
            ))}
          </optgroup>
        </select>

        <input
          className="input"
          style={{ maxWidth: 220 }}
          placeholder="Locus (e.g. chr1:1-5000)"
          value={locus}
          onChange={(e) => setLocus(e.target.value)}
        />
        <button className="btn btn-sm btn-primary" onClick={initBrowser} disabled={loading}>
          <RefreshCw size={12} /> {loading ? 'Loading...' : 'Reload Track'}
        </button>
      </div>

      {error && (
        <div style={{ padding: 10, borderRadius: 6, background: 'var(--amber-soft)', color: 'var(--amber)', marginBottom: 12, fontSize: 12 }}>
          {error}
        </div>
      )}

      <div
        ref={containerRef}
        className="igv-host"
        style={{
          minHeight: 380,
          border: '1px solid var(--border)',
          borderRadius: 8,
          background: '#ffffff',
          color: '#14202b',
          padding: 8,
          overflow: 'auto',
        }}
      />
    </div>
  );
}
