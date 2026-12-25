import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';

function colorFor(status) {
  if (status === 'up') return '#dc2626';
  if (status === 'down') return '#2563eb';
  return '#94a3b8';
}

export default function DeDashboard({ artifact, data }) {
  const [plotMode, setPlotMode] = useState('volcano');
  const [filter, setFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [hovered, setHovered] = useState(null);

  const points = data.points || [];

  const plotted = useMemo(() => {
    return points
      .filter((p) => p.log2FoldChange !== null && (plotMode === 'volcano' ? p.padj !== null : p.baseMean !== null))
      .map((p) => ({
        ...p,
        x: plotMode === 'volcano' ? p.log2FoldChange : Math.log10(Math.max(p.baseMean, 1)),
        y: plotMode === 'volcano' ? -Math.log10(Math.max(p.padj, 1e-30)) : p.log2FoldChange,
      }));
  }, [points, plotMode]);

  const bounds = useMemo(() => {
    if (!plotted.length) return { xMin: -5, xMax: 5, yMin: 0, yMax: 10 };
    const xs = plotted.map((p) => p.x);
    const ys = plotted.map((p) => p.y);
    return {
      xMin: Math.min(...xs) - 0.5,
      xMax: Math.max(...xs) + 0.5,
      yMin: plotMode === 'volcano' ? 0 : Math.min(...ys) - 0.5,
      yMax: Math.max(...ys) + 1.0,
    };
  }, [plotted, plotMode]);

  const w = 680;
  const h = 320;
  const pad = { l: 56, r: 24, t: 20, b: 44 };
  const sx = (x) => pad.l + ((x - bounds.xMin) / Math.max(bounds.xMax - bounds.xMin, 0.1)) * (w - pad.l - pad.r);
  const sy = (y) => h - pad.b - ((y - bounds.yMin) / Math.max(bounds.yMax - bounds.yMin, 0.1)) * (h - pad.t - pad.b);

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return points.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (q && !p.gene.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [points, filter, statusFilter]);

  const exportCsv = () => {
    const lines = ['gene,baseMean,log2FoldChange,pvalue,padj,status'];
    rows.forEach((r) => {
      lines.push(`${r.gene},${r.baseMean ?? ''},${r.log2FoldChange ?? ''},${r.pvalue ?? ''},${r.padj ?? ''},${r.status}`);
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${artifact.name}.filtered.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const xTicks = useMemo(() => {
    const out = [];
    for (let i = 0; i <= 4; i++) {
      out.push(bounds.xMin + ((bounds.xMax - bounds.xMin) * i) / 4);
    }
    return out;
  }, [bounds]);

  const yTicks = useMemo(() => {
    const out = [];
    for (let i = 0; i <= 4; i++) {
      out.push(bounds.yMin + ((bounds.yMax - bounds.yMin) * i) / 4);
    }
    return out;
  }, [bounds]);

  const placedLabels = useMemo(() => {
    const cands = plotted
      .filter((p) => p.status !== 'ns' && Math.abs(p.log2FoldChange) >= 2.2)
      .sort((a, b) => Math.abs(b.log2FoldChange) - Math.abs(a.log2FoldChange))
      .slice(0, 12);
    const placed = [];
    cands.forEach((p) => {
      const px = sx(p.x);
      const py = sy(p.y);
      const anchor = p.x < (bounds.xMin + bounds.xMax) / 2 ? 'start' : 'end';
      const lx = anchor === 'start' ? px + 8 : px - 8;
      let ly = py + 3;
      const offsets = [0, -11, 11, -22, 22, -33];
      for (const dy of offsets) {
        const candY = Math.max(pad.t + 10, Math.min(h - pad.b - 4, py + 3 + dy));
        const clash = placed.some((q) => Math.abs(q.lx - lx) < 48 && Math.abs(q.ly - candY) < 11);
        if (!clash) {
          ly = candY;
          break;
        }
      }
      placed.push({ gene: p.gene, px, py, lx, ly, anchor, nudged: Math.abs(ly - (py + 3)) > 6 });
    });
    return placed;
  }, [plotted, bounds]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title">{artifact.name}</h2>
          <p className="wb-card-sub">
            Differential expression results · Significance: |log₂FC| ≥ 1 &amp; padj &lt; 0.05
          </p>
        </div>
        <div className="inline-row">
          <div className="wb-nav-pills">
            <button className={`wb-nav-pill ${plotMode === 'volcano' ? 'active' : ''}`} onClick={() => setPlotMode('volcano')}>
              Volcano
            </button>
            <button className={`wb-nav-pill ${plotMode === 'ma' ? 'active' : ''}`} onClick={() => setPlotMode('ma')}>
              MA Plot
            </button>
          </div>
          <button className="btn btn-sm" onClick={exportCsv}>
            <Download size={13} /> Export CSV
          </button>
        </div>
      </div>

      <div className="stat-row">
        <div className="stat-pill">
          <div className="stat-pill-lbl">Total Genes</div>
          <div className="stat-pill-val">{data.total_genes}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Upregulated</div>
          <div className="stat-pill-val" style={{ color: 'var(--red)' }}>{data.up_count}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Downregulated</div>
          <div className="stat-pill-val" style={{ color: 'var(--blue)' }}>{data.down_count}</div>
        </div>
      </div>

      <div style={{ position: 'relative', border: '1px solid var(--border)', borderRadius: 8, background: '#fff', padding: 8, marginBottom: 16 }}>
        <svg width="100%" viewBox={`0 0 ${w} ${h}`}>
          <line x1={pad.l} y1={h - pad.b} x2={w - pad.r} y2={h - pad.b} stroke="#94a3b8" />
          <line x1={pad.l} y1={pad.t} x2={pad.l} y2={h - pad.b} stroke="#94a3b8" />

          {xTicks.map((t, i) => (
            <g key={`xt-${i}`}>
              <line x1={sx(t)} y1={h - pad.b} x2={sx(t)} y2={h - pad.b + 5} stroke="#94a3b8" />
              <text x={sx(t)} y={h - pad.b + 16} textAnchor="middle" fontSize="9.5" fill="#64748b" fontFamily="var(--font-mono)">
                {t.toFixed(1)}
              </text>
            </g>
          ))}
          {yTicks.map((t, i) => (
            <g key={`yt-${i}`}>
              <line x1={pad.l - 5} y1={sy(t)} x2={pad.l} y2={sy(t)} stroke="#94a3b8" />
              <text x={pad.l - 8} y={sy(t) + 3} textAnchor="end" fontSize="9.5" fill="#64748b" fontFamily="var(--font-mono)">
                {t.toFixed(1)}
              </text>
            </g>
          ))}

          {plotMode === 'volcano' && (
            <>
              <line x1={sx(-1)} y1={pad.t} x2={sx(-1)} y2={h - pad.b} stroke="#cbd5e1" strokeDasharray="4 4" />
              <line x1={sx(1)} y1={pad.t} x2={sx(1)} y2={h - pad.b} stroke="#cbd5e1" strokeDasharray="4 4" />
              <line x1={pad.l} y1={sy(-Math.log10(0.05))} x2={w - pad.r} y2={sy(-Math.log10(0.05))} stroke="#cbd5e1" strokeDasharray="4 4" />
            </>
          )}
          {plotMode === 'ma' && (
            <line x1={pad.l} y1={sy(0)} x2={w - pad.r} y2={sy(0)} stroke="#cbd5e1" strokeDasharray="4 4" />
          )}

          {plotted.map((p) => (
            <circle
              key={p.gene}
              cx={sx(p.x)}
              cy={sy(p.y)}
              r={hovered?.gene === p.gene ? 7 : p.status === 'ns' ? 3.8 : 5}
              fill={colorFor(p.status)}
              opacity={p.status === 'ns' ? 0.6 : 0.9}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => setHovered(p)}
              onMouseLeave={() => setHovered(null)}
            />
          ))}

          {placedLabels.map((lbl) => (
            <g key={`lbl-${lbl.gene}`}>
              {lbl.nudged && (
                <line
                  x1={lbl.px}
                  y1={lbl.py}
                  x2={lbl.anchor === 'start' ? lbl.lx - 2 : lbl.lx + 2}
                  y2={lbl.ly - 3}
                  stroke="#94a3b8"
                  strokeWidth="0.9"
                />
              )}
              <text
                x={lbl.lx}
                y={lbl.ly}
                textAnchor={lbl.anchor}
                fontSize="9.5"
                fill="#1e293b"
                fontWeight="600"
              >
                {lbl.gene}
              </text>
            </g>
          ))}

          <text x={w / 2} y={h - 6} textAnchor="middle" fontSize="11" fill="#475569">
            {plotMode === 'volcano' ? 'log₂ Fold Change' : 'log₁₀(baseMean)'}
          </text>
          <text x={14} y={h / 2} textAnchor="middle" fontSize="11" fill="#475569" transform={`rotate(-90 14 ${h / 2})`}>
            {plotMode === 'volcano' ? '−log₁₀(padj)' : 'log₂ Fold Change'}
          </text>
        </svg>

        {hovered && (
          <div
            style={{
              position: 'absolute',
              top: 14,
              right: 14,
              background: '#14202b',
              color: '#fff',
              padding: '7px 10px',
              borderRadius: 6,
              fontSize: 11.5,
              fontFamily: 'var(--font-mono)',
            }}
          >
            <div><strong>{hovered.gene}</strong></div>
            <div>log2FC: {hovered.log2FoldChange?.toFixed(3)}</div>
            <div>padj: {hovered.padj?.toExponential(2)}</div>
          </div>
        )}
      </div>

      <div className="inline-row" style={{ marginBottom: 10 }}>
        <input
          className="input"
          style={{ maxWidth: 240 }}
          placeholder="Filter by gene symbol..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <select className="select" style={{ maxWidth: 160 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All genes</option>
          <option value="up">Upregulated</option>
          <option value="down">Downregulated</option>
          <option value="ns">Not significant</option>
        </select>
      </div>

      <div className="data-table-wrap" style={{ maxHeight: 280 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Gene</th>
              <th>log2FC</th>
              <th>baseMean</th>
              <th>padj</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.gene}>
                <td style={{ fontWeight: 600 }}>{r.gene}</td>
                <td style={{ color: r.log2FoldChange > 0 ? 'var(--red)' : r.log2FoldChange < 0 ? 'var(--blue)' : undefined }}>
                  {r.log2FoldChange?.toFixed(3) ?? '—'}
                </td>
                <td>{r.baseMean?.toFixed(1) ?? '—'}</td>
                <td>{r.padj !== null && r.padj !== undefined ? r.padj.toExponential(2) : '—'}</td>
                <td>
                  <span className={`badge ${r.status === 'up' ? 'badge-red' : r.status === 'down' ? 'badge-blue' : 'badge-neutral'}`}>
                    {r.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
