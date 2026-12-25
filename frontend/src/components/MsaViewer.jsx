import React from 'react';
import { Play } from 'lucide-react';

function resColor(ch) {
  if (ch === '-' || ch === '.') return 'transparent';
  if ('AVILM'.includes(ch)) return '#dbeafe';
  if ('FYW'.includes(ch)) return '#ccfbf1';
  if ('KRH'.includes(ch)) return '#fee2e2';
  if ('DE'.includes(ch)) return '#fef3c7';
  if ('STNQ'.includes(ch)) return '#dcfce7';
  if ('CGP'.includes(ch)) return '#e2e8f0';
  return '#f1f5f9';
}

export default function MsaViewer({ artifact, data, onRunPlugin }) {
  const seqs = data.sequences || [];
  const alnLen = data.alignment_length || 0;
  const consensus = data.consensus || '';
  const consVals = data.conservation || [];

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title">{artifact.name}</h2>
          <p className="wb-card-sub">
            {seqs.length} sequences · {alnLen} aligned columns
          </p>
        </div>
        <div className="inline-row">
          <button className="btn btn-sm btn-primary" onClick={() => onRunPlugin('iqtree3', { alignment: [artifact.id] })}>
            <Play size={13} /> Build Tree (IQ-TREE 3)
          </button>
        </div>
      </div>

      <div className="msa-scroll">
        <div className="msa-row" style={{ background: '#f8fafc', fontSize: 10, color: '#64748b' }}>
          <div className="msa-name" style={{ background: '#f8fafc', color: '#64748b' }}>Position</div>
          {Array.from({ length: alnLen }).map((_, i) => (
            <span key={i} className="msa-cell">
              {(i + 1) % 10 === 0 ? String(i + 1).slice(-2) : i % 10 === 0 ? '|' : ''}
            </span>
          ))}
        </div>

        {seqs.map((s) => (
          <div className="msa-row" key={s.id}>
            <div className="msa-name" title={s.id}>{s.id}</div>
            {Array.from({ length: alnLen }).map((_, i) => {
              const ch = s.sequence[i] || '-';
              return (
                <span key={i} className="msa-cell" style={{ background: resColor(ch), color: ch === '-' ? '#94a3b8' : '#0f172a' }}>
                  {ch}
                </span>
              );
            })}
          </div>
        ))}

        <div className="msa-row" style={{ background: '#f0fdfa', borderTop: '2px solid #99f6e4' }}>
          <div className="msa-name" style={{ background: '#f0fdfa', fontWeight: 700, color: 'var(--accent-ink)' }}>
            Consensus
          </div>
          {Array.from({ length: alnLen }).map((_, i) => (
            <span
              key={i}
              className="msa-cell"
              style={{
                fontWeight: 700,
                color: (consVals[i] || 0) >= 0.8 ? '#0f766e' : '#64748b',
              }}
              title={`Conservation: ${Math.round((consVals[i] || 0) * 100)}%`}
            >
              {consensus[i] || '-'}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
