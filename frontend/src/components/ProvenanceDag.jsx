import React from 'react';

export default function ProvenanceDag({ lineage, onSelectArtifact }) {
  const nodes = lineage?.nodes || [];
  const edges = lineage?.edges || [];
  if (nodes.length <= 1) {
    return (
      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
        No upstream or downstream jobs recorded yet for this artifact.
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {nodes.map((n) => {
        const isFocus = n.id === lineage.focus;
        const isJob = n.kind === 'job';
        return (
          <div
            key={n.id}
            onClick={() => !isJob && onSelectArtifact?.(n.ref_id)}
            style={{
              padding: '6px 9px',
              borderRadius: 6,
              border: `1px solid ${isFocus ? 'var(--accent)' : 'var(--border)'}`,
              background: isJob ? 'var(--blue-soft)' : isFocus ? 'var(--bg-active)' : 'var(--bg-canvas)',
              cursor: isJob ? 'default' : 'pointer',
              fontSize: 11.5,
            }}
          >
            <div style={{ fontWeight: 600, color: isJob ? 'var(--blue)' : 'var(--text-primary)' }}>
              {isJob ? `Job: ${n.label}` : n.label}
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{n.meta}</div>
          </div>
        );
      })}
      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
        {edges.length} lineage link{edges.length === 1 ? '' : 's'}
      </div>
    </div>
  );
}
