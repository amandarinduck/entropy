import React, { useEffect, useRef, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';

const BASE_COLORS = {
  A: '#16a34a',
  C: '#2563eb',
  G: '#1f2937',
  T: '#dc2626',
};

export default function SangerViewer({ artifact, data }) {
  const canvasRef = useRef(null);
  const [xScale, setXScale] = useState(2.2);
  const [showTrim, setShowTrim] = useState(true);

  const traceLen = data.trace_length || 0;
  const width = Math.max(820, Math.round(traceLen * xScale) + 60);
  const height = 250;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);

    const padX = 24;
    const traceTop = 58;
    const traceBottom = 190;
    const qBottom = 236;
    const qMaxH = 34;

    const traces = data.traces || {};
    let maxVal = 1;
    ['A', 'C', 'G', 'T'].forEach((b) => {
      const arr = traces[b] || [];
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] > maxVal) maxVal = arr[i];
      }
    });

    // Optional shaded low-quality trim regions
    const peaks = data.peak_locations || [];
    const trim = data.suggested_trim || { start: 0, end: data.length };
    if (showTrim && peaks.length > 0) {
      ctx.fillStyle = 'rgba(220, 38, 38, 0.08)';
      if (trim.start > 0 && trim.start < peaks.length) {
        ctx.fillRect(padX, traceTop - 8, peaks[trim.start] * xScale, traceBottom - traceTop + 12);
      }
      if (trim.end > 0 && trim.end < peaks.length) {
        const startX = padX + peaks[trim.end] * xScale;
        ctx.fillRect(startX, traceTop - 8, width - startX, traceBottom - traceTop + 12);
      }
    }

    // Baseline
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, traceBottom);
    ctx.lineTo(width - 10, traceBottom);
    ctx.stroke();

    // Draw 4 chromatogram channels
    ['A', 'C', 'G', 'T'].forEach((b) => {
      const arr = traces[b] || [];
      if (!arr.length) return;
      ctx.strokeStyle = BASE_COLORS[b];
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const x = padX + i * xScale;
        const y = traceBottom - (arr[i] / maxVal) * (traceBottom - traceTop);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    });

    // Called bases + quality bars
    const seq = data.sequence || '';
    const quals = data.quality_scores || [];
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    for (let i = 0; i < seq.length; i++) {
      const px = padX + (peaks[i] ?? i * 10) * xScale;
      const base = seq[i];
      ctx.fillStyle = BASE_COLORS[base] || '#475569';
      ctx.fillText(base, px, 42);

      if ((i + 1) % 10 === 0) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 9px "JetBrains Mono", monospace';
        ctx.fillText(String(i + 1), px, 20);
        ctx.font = '600 11px "JetBrains Mono", monospace';
      }

      const q = quals[i] ?? 0;
      const qh = Math.min(qMaxH, (q / 50) * qMaxH);
      ctx.fillStyle = q >= 30 ? '#16a34a' : q >= 20 ? '#d97706' : '#dc2626';
      ctx.fillRect(px - 3, qBottom - qh, 6, qh);
    }
  }, [data, xScale, width, showTrim]);

  const trim = data.suggested_trim || { start: 0, end: data.length };

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title">{data.sample_name || artifact.name}</h2>
          <p className="wb-card-sub">
            ABIF chromatogram trace viewer · Order: {data.channel_order || 'GATC'}
          </p>
        </div>
        <div className="inline-row">
          <label className="inline-row" style={{ fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input type="checkbox" checked={showTrim} onChange={(e) => setShowTrim(e.target.checked)} />
            Highlight Q&lt;20 trim ends
          </label>
          <button className="btn btn-sm" onClick={() => setXScale((s) => Math.max(0.9, +(s - 0.4).toFixed(1)))}>
            <ZoomOut size={13} />
          </button>
          <button className="btn btn-sm" onClick={() => setXScale((s) => Math.min(6, +(s + 0.4).toFixed(1)))}>
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      <div className="stat-row">
        <div className="stat-pill">
          <div className="stat-pill-lbl">Read Length</div>
          <div className="stat-pill-val">{data.length} bp</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Mean Q-Score</div>
          <div className="stat-pill-val" style={{ color: data.mean_quality >= 30 ? 'var(--green)' : 'var(--amber)' }}>
            Q{data.mean_quality}
          </div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Q≥20 Trim Window</div>
          <div className="stat-pill-val">{trim.start + 1}..{trim.end}</div>
        </div>
      </div>

      <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }}>
        <canvas ref={canvasRef} width={width} height={height} style={{ display: 'block' }} />
      </div>

      <div className="inline-row" style={{ marginTop: 10, fontSize: 11.5, color: 'var(--text-secondary)' }}>
        <span style={{ color: 'var(--nt-a)', fontWeight: 700 }}>A</span>
        <span style={{ color: 'var(--nt-c)', fontWeight: 700 }}>C</span>
        <span style={{ color: 'var(--nt-g)', fontWeight: 700 }}>G</span>
        <span style={{ color: 'var(--nt-t)', fontWeight: 700 }}>T</span>
        <span style={{ marginLeft: 8 }}>
          Quality bars: <strong style={{ color: 'var(--green)' }}>Q≥30</strong> ·{' '}
          <strong style={{ color: 'var(--amber)' }}>Q20–29</strong> ·{' '}
          <strong style={{ color: 'var(--red)' }}>Q&lt;20</strong>
        </span>
      </div>
    </div>
  );
}
