import React, { useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';

function variantClass(ref, alt) {
  const r = String(ref || '').trim();
  const a = String(alt || '').split(',')[0].trim();
  if (r.length === 1 && a.length === 1) return 'SNP';
  if (a.length > r.length) return 'INS';
  if (a.length < r.length) return 'DEL';
  return 'MNP';
}

function classColor(cls) {
  if (cls === 'SNP') return '#0f766e';
  if (cls === 'INS') return '#2563eb';
  if (cls === 'DEL') return '#dc2626';
  return '#d97706';
}

export default function VariantTrackViewer({ artifact, data, onRunPlugin }) {
  const rows = data.rows || [];
  const cols = data.columns || [];
  const [chromFilter, setChromFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [hovered, setHovered] = useState(null);

  const chroms = useMemo(() => {
    const s = new Set();
    rows.forEach((r) => {
      if (r.CHROM) s.add(r.CHROM);
    });
    return Array.from(s);
  }, [rows]);

  const enriched = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .map((r, idx) => ({
        ...r,
        _idx: idx,
        _pos: Number(r.POS) || 0,
        _qual: Number(r.QUAL) || 0,
        _cls: variantClass(r.REF, r.ALT),
      }))
      .filter((r) => {
        if (chromFilter !== 'all' && r.CHROM !== chromFilter) return false;
        if (q && !`${r.CHROM} ${r.POS} ${r.ID} ${r.REF} ${r.ALT} ${r.INFO}`.toLowerCase().includes(q)) return false;
        return true;
      });
  }, [rows, chromFilter, search]);

  const summary = useMemo(() => {
    let snp = 0;
    let indel = 0;
    let pass = 0;
    enriched.forEach((r) => {
      if (r._cls === 'SNP') snp++;
      else indel++;
      if (!r.FILTER || r.FILTER === 'PASS' || r.FILTER === '.') pass++;
    });
    return { total: enriched.length, snp, indel, pass };
  }, [enriched]);

  const maxPos = useMemo(() => Math.max(...enriched.map((r) => r._pos), 1000), [enriched]);
  const maxQual = useMemo(() => Math.max(...enriched.map((r) => r._qual), 60), [enriched]);

  const w = 680;
  const h = 150;
  const pad = { l: 48, r: 20, t: 18, b: 32 };
  const sx = (pos) => pad.l + (pos / maxPos) * (w - pad.l - pad.r);
  const sy = (qual) => h - pad.b - (qual / maxQual) * (h - pad.t - pad.b);

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title">{artifact.name}</h2>
          <p className="wb-card-sub">
            Genomic variant track viewer · {chroms.length} contig{chroms.length === 1 ? '' : 's'}
          </p>
        </div>
        <div className="inline-row">
          <button
            className="btn btn-sm"
            onClick={() => onRunPlugin('external-igv', { file: [artifact.id] })}
          >
            <ExternalLink size={12} /> Open in IGV
          </button>
          <button
            className="btn btn-sm"
            onClick={() => onRunPlugin('external-jbrowse2', { file: [artifact.id] })}
          >
            <ExternalLink size={12} /> Open in JBrowse 2
          </button>
        </div>
      </div>

      <div className="stat-row">
        <div className="stat-pill">
          <div className="stat-pill-lbl">Variants</div>
          <div className="stat-pill-val">{summary.total}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">SNPs</div>
          <div className="stat-pill-val" style={{ color: 'var(--accent)' }}>{summary.snp}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Indels / MNPs</div>
          <div className="stat-pill-val" style={{ color: 'var(--blue)' }}>{summary.indel}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">PASS Filter</div>
          <div className="stat-pill-val" style={{ color: 'var(--green)' }}>{summary.pass}</div>
        </div>
      </div>

      <div style={{ position: 'relative', border: '1px solid var(--border)', borderRadius: 8, background: '#fff', padding: 8, marginBottom: 14 }}>
        <svg width="100%" viewBox={`0 0 ${w} ${h}`}>
          <line x1={pad.l} y1={h - pad.b} x2={w - pad.r} y2={h - pad.b} stroke="#94a3b8" />
          <line x1={pad.l} y1={pad.t} x2={pad.l} y2={h - pad.b} stroke="#94a3b8" />
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const pos = Math.round(t * maxPos);
            return (
              <g key={t}>
                <line x1={sx(pos)} y1={h - pad.b} x2={sx(pos)} y2={h - pad.b + 4} stroke="#94a3b8" />
                <text x={sx(pos)} y={h - pad.b + 15} textAnchor="middle" fontSize="9" fill="#64748b" fontFamily="var(--font-mono)">
                  {pos.toLocaleString()}
                </text>
              </g>
            );
          })}
          {enriched.map((r) => {
            const x = sx(r._pos);
            const y = sy(r._qual);
            const col = classColor(r._cls);
            return (
              <g
                key={r._idx}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHovered(r)}
                onMouseLeave={() => setHovered(null)}
              >
                <line x1={x} y1={h - pad.b} x2={x} y2={y} stroke={col} strokeWidth="2" opacity="0.7" />
                <circle cx={x} cy={y} r={hovered?._idx === r._idx ? 6 : 4} fill={col} />
              </g>
            );
          })}
          <text x={14} y={h / 2} textAnchor="middle" fontSize="10" fill="#475569" transform={`rotate(-90 14 ${h / 2})`}>
            QUAL
          </text>
          <text x={w / 2} y={h - 4} textAnchor="middle" fontSize="10" fill="#475569">
            Genomic Coordinate (bp)
          </text>
        </svg>

        {hovered && (
          <div
            style={{
              position: 'absolute',
              top: 10,
              right: 12,
              background: '#14202b',
              color: '#fff',
              padding: '6px 9px',
              borderRadius: 6,
              fontSize: 11,
              fontFamily: 'var(--font-mono)',
            }}
          >
            <strong>{hovered.CHROM}:{hovered.POS}</strong> ({hovered._cls}) {hovered.REF}&rarr;{hovered.ALT} · QUAL {hovered.QUAL}
          </div>
        )}
      </div>

      <div className="inline-row" style={{ marginBottom: 10 }}>
        <select className="select" style={{ maxWidth: 180 }} value={chromFilter} onChange={(e) => setChromFilter(e.target.value)}>
          <option value="all">All contigs ({chroms.length})</option>
          {chroms.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input
          className="input"
          style={{ maxWidth: 260 }}
          placeholder="Filter position, gene, INFO..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="data-table-wrap" style={{ maxHeight: 280 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Type</th>
              {cols.slice(0, 8).map((c) => <th key={c}>{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {enriched.map((r) => (
              <tr key={r._idx}>
                <td>
                  <span className="badge" style={{ background: `${classColor(r._cls)}1a`, color: classColor(r._cls) }}>
                    {r._cls}
                  </span>
                </td>
                {cols.slice(0, 8).map((c) => <td key={c}>{String(r[c] ?? '')}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
