import React, { useMemo, useState } from 'react';
import { Download, Plus, Trash2, Play, Search } from 'lucide-react';
import { api } from '../api.js';

const FEAT_COLORS = {
  promoter: '#0d9488',
  CDS: '#2563eb',
  terminator: '#dc2626',
  rep_origin: '#d97706',
  gene: '#0284c7',
  misc_feature: '#64748b',
};

function featColor(type) {
  return FEAT_COLORS[type] || '#64748b';
}

function CircularMap({ length, features, selectedId, onSelect }) {
  const width = 440;
  const height = 370;
  const cx = width / 2;
  const cy = height / 2;
  const r = 92;
  const count = features.length;

  // Scale label typography and truncation smoothly as feature count grows
  const fontSize = count <= 6 ? 10.5 : count <= 10 ? 9.5 : count <= 16 ? 8.5 : 7.5;
  const maxChars = count <= 8 ? 16 : count <= 14 ? 13 : 10;
  const minGapY = fontSize + 4;

  const arcPath = (start, end, radius) => {
    const total = Math.max(length, 1);
    const a1 = ((start - 1) / total) * Math.PI * 2 - Math.PI / 2;
    const a2 = (end / total) * Math.PI * 2 - Math.PI / 2;
    const x1 = cx + radius * Math.cos(a1);
    const y1 = cy + radius * Math.sin(a1);
    const x2 = cx + radius * Math.cos(a2);
    const y2 = cy + radius * Math.sin(a2);
    const large = end - start > total / 2 ? 1 : 0;
    return `M ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2}`;
  };

  // Place outer labels on left/right columns with greedy vertical collision avoidance
  const placed = useMemo(() => {
    const total = Math.max(length, 1);
    const items = features.map((f, idx) => {
      const ringR = f.strand < 0 ? r - 12 : r + 12;
      const midAngle = (((f.start + f.end) / 2 - 1) / total) * Math.PI * 2 - Math.PI / 2;
      const ax = cx + ringR * Math.cos(midAngle);
      const ay = cy + ringR * Math.sin(midAngle);
      const labelR = r + 32;
      const rawX = cx + labelR * Math.cos(midAngle);
      const rawY = cy + labelR * Math.sin(midAngle);
      const side = Math.cos(midAngle) >= 0 ? 'right' : 'left';
      return { f, idx, ringR, midAngle, ax, ay, rawX, rawY, lx: rawX, ly: rawY, side };
    });

    ['right', 'left'].forEach((side) => {
      const group = items.filter((it) => it.side === side).sort((a, b) => a.rawY - b.rawY);
      // Forward pass: push overlapping labels downward
      for (let i = 1; i < group.length; i++) {
        if (group[i].ly - group[i - 1].ly < minGapY) {
          group[i].ly = group[i - 1].ly + minGapY;
        }
      }
      // Clamp bottom and push upward if needed
      const maxY = height - 14;
      const minY = 14;
      if (group.length && group[group.length - 1].ly > maxY) {
        group[group.length - 1].ly = maxY;
        for (let i = group.length - 2; i >= 0; i--) {
          if (group[i + 1].ly - group[i].ly < minGapY) {
            group[i].ly = group[i + 1].ly - minGapY;
          }
        }
      }
      group.forEach((it) => {
        it.ly = Math.max(minY, Math.min(maxY, it.ly));
        const dy = Math.abs(it.ly - cy);
        const horiz = Math.sqrt(Math.max(0, (r + 36) ** 2 - Math.min(dy, r + 28) ** 2));
        it.lx = side === 'right' ? Math.min(width - 78, cx + Math.max(horiz, 36)) : Math.max(78, cx - Math.max(horiz, 36));
      });
    });

    return items;
  }, [features, length, minGapY]);

  return (
    <svg width="100%" viewBox={`0 0 ${width} ${height}`} style={{ display: 'block', margin: '0 auto', maxWidth: 440 }}>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--border-strong)" strokeWidth="4" />
      <text x={cx} y={cy - 6} textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--text-primary)">
        Circular Map
      </text>
      <text x={cx} y={cy + 12} textAnchor="middle" fontSize="11" fill="var(--text-muted)" fontFamily="var(--font-mono)">
        {length.toLocaleString()} bp
      </text>
      {placed.map((it) => {
        const { f, idx, ringR, ax, ay, lx, ly, side } = it;
        const active = selectedId === f.id;
        const label = (f.label || f.type);
        const shortLabel = label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
        const anchor = side === 'right' ? 'start' : 'end';
        const lineEndX = side === 'right' ? lx - 4 : lx + 4;
        return (
          <g key={f.id || idx} onClick={() => onSelect(f.id)} style={{ cursor: 'pointer' }}>
            <path
              d={arcPath(f.start, f.end, ringR)}
              fill="none"
              stroke={featColor(f.type)}
              strokeWidth={active ? 10 : 7.5}
              strokeLinecap="butt"
              opacity={active ? 1 : 0.88}
            />
            <line
              x1={ax}
              y1={ay}
              x2={lineEndX}
              y2={ly}
              stroke={active ? featColor(f.type) : 'var(--border-strong)'}
              strokeWidth={active ? 1.2 : 0.85}
              opacity={active ? 0.95 : 0.75}
            />
            <text
              x={lx}
              y={ly}
              textAnchor={anchor}
              dominantBaseline="middle"
              fontSize={fontSize}
              fontWeight={active ? '700' : '600'}
              fill={active ? 'var(--text-primary)' : 'var(--text-secondary)'}
            >
              <title>{label} ({f.start}..{f.end})</title>
              {shortLabel}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function LinearMap({ length, features, selectedId, onSelect }) {
  const w = 640;
  const scale = (pos) => 24 + ((pos - 1) / Math.max(length, 1)) * (w - 48);
  return (
    <svg width="100%" viewBox={`0 0 ${w} 145`} style={{ background: '#f8fafc', borderRadius: 8, border: '1px solid var(--border)' }}>
      <line x1={24} y1={72} x2={w - 24} y2={72} stroke="#94a3b8" strokeWidth="3" />
      {[0, 0.25, 0.5, 0.75, 1].map((t) => {
        const bp = Math.round(t * length);
        const x = 24 + t * (w - 48);
        return (
          <g key={t}>
            <line x1={x} y1={66} x2={x} y2={78} stroke="#64748b" strokeWidth="1" />
            <text x={x} y={92} textAnchor="middle" fontSize="9.5" fill="#64748b" fontFamily="var(--font-mono)">
              {bp.toLocaleString()}
            </text>
          </g>
        );
      })}
      {features.map((f, idx) => {
        const x1 = scale(f.start);
        const x2 = Math.max(x1 + 6, scale(f.end));
        const y = f.strand < 0 ? 104 : 38;
        const active = selectedId === f.id;
        return (
          <g key={f.id || idx} onClick={() => onSelect(f.id)} style={{ cursor: 'pointer' }}>
            <rect
              x={x1}
              y={y}
              width={x2 - x1}
              height={16}
              rx={4}
              fill={featColor(f.type)}
              stroke={active ? '#0f172a' : 'none'}
              strokeWidth={active ? 2 : 0}
              opacity={active ? 1 : 0.88}
            />
            <text x={(x1 + x2) / 2} y={y - 4} textAnchor="middle" fontSize="9.5" fill="#334155">
              {(f.label || f.type).slice(0, 16)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export default function SequenceViewer({ projectId, artifact, data, editCount, onRefresh, onRunPlugin, notify }) {
  const [selectedFeatId, setSelectedFeatId] = useState(null);
  const [viewMode, setViewMode] = useState(data.topology === 'circular' ? 'circular' : 'linear');
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ label: '', type: 'misc_feature', start: 1, end: 100, strand: 1 });

  const formattedSeq = useMemo(() => {
    const seq = data.sequence || '';
    const limit = Math.min(seq.length, 6000);
    const lines = [];
    for (let i = 0; i < limit; i += 60) {
      const chunk = seq.slice(i, i + 60);
      const groups = chunk.match(/.{1,10}/g) || [];
      lines.push(`${String(i + 1).padStart(6, ' ')}  ${groups.join(' ')}`);
    }
    if (seq.length > limit) lines.push(`... (${(seq.length - limit).toLocaleString()} more residues omitted in preview)`);
    return lines.join('\n');
  }, [data.sequence]);

  const handleAdd = async (e) => {
    e.preventDefault();
    try {
      const fid = `user-${Date.now()}`;
      await api.addAnnotation(projectId, artifact.id, 'add', {
        id: fid,
        label: form.label.trim() || form.type,
        type: form.type,
        start: Math.max(1, Number(form.start)),
        end: Math.min(Math.max(1, data.length), Number(form.end)),
        strand: Number(form.strand),
        qualifiers: {},
      });
      setShowAdd(false);
      setForm({ label: '', type: 'misc_feature', start: 1, end: Math.min(100, data.length), strand: 1 });
      notify('Annotation saved (non-destructive patch)');
      onRefresh();
    } catch (err) {
      notify(err.message, true);
    }
  };

  const handleDelete = async (fid) => {
    try {
      await api.addAnnotation(projectId, artifact.id, 'delete', { id: fid });
      if (selectedFeatId === fid) setSelectedFeatId(null);
      notify('Annotation removed');
      onRefresh();
    } catch (err) {
      notify(err.message, true);
    }
  };

  const stats = data.sequence_stats || {};

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title">{data.id || artifact.name}</h2>
          <p className="wb-card-sub">{data.description || 'Sequence & feature annotation viewer'}</p>
        </div>
        <div className="inline-row">
          <div className="wb-nav-pills">
            <button
              className={`wb-nav-pill ${viewMode === 'circular' ? 'active' : ''}`}
              onClick={() => setViewMode('circular')}
            >
              Circular
            </button>
            <button
              className={`wb-nav-pill ${viewMode === 'linear' ? 'active' : ''}`}
              onClick={() => setViewMode('linear')}
            >
              Linear
            </button>
          </div>
          <button className="btn btn-sm btn-primary" onClick={() => setShowAdd((v) => !v)}>
            <Plus size={13} /> Add Feature
          </button>
          <a className="btn btn-sm" href={api.exportUrl(projectId, artifact.id, 'gff3')} target="_blank" rel="noreferrer">
            <Download size={13} /> GFF3
          </a>
          <a className="btn btn-sm" href={api.exportUrl(projectId, artifact.id, 'genbank')} target="_blank" rel="noreferrer">
            <Download size={13} /> GenBank
          </a>
          <button className="btn btn-sm" onClick={() => onRunPlugin('seq-stats', { sequence: [artifact.id] })}>
            <Play size={13} /> Seq Stats
          </button>
          <button
            className="btn btn-sm"
            onClick={() =>
              onRunPlugin(
                'ncbi-blast',
                { query: [artifact.id] },
                stats.is_protein
                  ? { program: 'blastp', database: 'swissprot' }
                  : { program: 'blastn', database: 'core_nt' },
              )
            }
          >
            <Search size={13} /> {stats.is_protein ? 'BLASTp' : 'BLASTn'}
          </button>
        </div>
      </div>

      <div className="stat-row">
        <div className="stat-pill">
          <div className="stat-pill-lbl">Length</div>
          <div className="stat-pill-val">{(data.length || 0).toLocaleString()} {stats.is_protein ? 'aa' : 'bp'}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Topology</div>
          <div className="stat-pill-val" style={{ textTransform: 'capitalize' }}>{data.topology}</div>
        </div>
        {!stats.is_protein && (
          <div className="stat-pill">
            <div className="stat-pill-lbl">GC Content</div>
            <div className="stat-pill-val">{stats.gc_percent ?? 0}%</div>
          </div>
        )}
        <div className="stat-pill">
          <div className="stat-pill-lbl">Features</div>
          <div className="stat-pill-val">{(data.features || []).length}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">User Revisions</div>
          <div className="stat-pill-val">{editCount || 0}</div>
        </div>
      </div>

      {showAdd && (
        <form
          onSubmit={handleAdd}
          style={{ background: 'var(--bg-subtle)', padding: 12, borderRadius: 8, border: '1px solid var(--border)', marginBottom: 14 }}
        >
          <div className="inline-row">
            <input
              className="input"
              style={{ maxWidth: 190 }}
              placeholder="Feature label"
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
              required
            />
            <select
              className="select"
              style={{ maxWidth: 140 }}
              value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value })}
            >
              {Object.keys(FEAT_COLORS).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <input
              className="input"
              type="number"
              style={{ maxWidth: 96 }}
              value={form.start}
              min={1}
              onChange={(e) => setForm({ ...form, start: e.target.value })}
              placeholder="Start"
            />
            <input
              className="input"
              type="number"
              style={{ maxWidth: 96 }}
              value={form.end}
              min={1}
              onChange={(e) => setForm({ ...form, end: e.target.value })}
              placeholder="End"
            />
            <select
              className="select"
              style={{ maxWidth: 110 }}
              value={form.strand}
              onChange={(e) => setForm({ ...form, strand: e.target.value })}
            >
              <option value={1}>+ forward</option>
              <option value={-1}>− reverse</option>
            </select>
            <button type="submit" className="btn btn-sm btn-primary">Save</button>
            <button type="button" className="btn btn-sm" onClick={() => setShowAdd(false)}>Cancel</button>
          </div>
        </form>
      )}

      <div className={viewMode === 'circular' ? 'seq-grid' : ''}>
        <div>
          {viewMode === 'circular' ? (
            <CircularMap
              length={data.length || 1}
              features={data.features || []}
              selectedId={selectedFeatId}
              onSelect={setSelectedFeatId}
            />
          ) : (
            <div style={{ marginBottom: 14 }}>
              <LinearMap
                length={data.length || 1}
                features={data.features || []}
                selectedId={selectedFeatId}
                onSelect={setSelectedFeatId}
              />
            </div>
          )}
        </div>

        <div>
          <div className="panel-title" style={{ marginBottom: 6 }}>Annotations ({(data.features || []).length})</div>
          <div className="data-table-wrap" style={{ maxHeight: 280 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Label</th>
                  <th>Type</th>
                  <th>Range</th>
                  <th>Strand</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {(data.features || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 18, fontFamily: 'var(--font-sans)' }}>
                      No features yet. Add an annotation manually or run an auto-annotation plugin.
                    </td>
                  </tr>
                ) : (
                  (data.features || []).map((f) => (
                    <tr
                      key={f.id}
                      onClick={() => setSelectedFeatId(f.id)}
                      style={{ background: selectedFeatId === f.id ? 'var(--bg-active)' : undefined, cursor: 'pointer' }}
                    >
                      <td style={{ fontFamily: 'var(--font-sans)', fontWeight: 600 }}>{f.label}</td>
                      <td>
                        <span className="badge" style={{ background: `${featColor(f.type)}1a`, color: featColor(f.type) }}>
                          {f.type}
                        </span>
                      </td>
                      <td>{f.start}..{f.end}</td>
                      <td>{f.strand < 0 ? '−' : '+'}</td>
                      <td>
                        <button className="btn-icon" title="Remove annotation" onClick={(e) => { e.stopPropagation(); handleDelete(f.id); }}>
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div style={{ marginTop: 16 }}>
        <div className="panel-title" style={{ marginBottom: 6 }}>Sequence Preview</div>
        <pre className="seq-bases">{formattedSeq}</pre>
      </div>
    </div>
  );
}
