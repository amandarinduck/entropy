import React, { useEffect, useRef, useState } from 'react';
import { Box, Download, GitCompare, RotateCcw, Play, Pause } from 'lucide-react';

export default function Structure3DViewer({ artifact, data, theme, onRunPlugin }) {
  const hostRef = useRef(null);
  const viewerRef = useRef(null);

  const [styleMode, setStyleMode] = useState('cartoon');
  const [colorMode, setColorMode] = useState(() => ((data.chains || []).length > 1 ? 'chain' : 'spectrum'));
  const [showSurface, setShowSurface] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const [error, setError] = useState('');

  const applyStyle = (viewer, style, color, surface) => {
    if (!viewer) return;
    viewer.removeAllSurfaces();
    let colorSpec;
    if (color === 'chain') {
      colorSpec = { colorscheme: 'chain' };
    } else if (color === 'ss') {
      colorSpec = { colorscheme: 'ssJmol' };
    } else if (color === 'bfactor') {
      colorSpec = { colorscheme: { prop: 'b', gradient: 'roygb', min: 50, max: 100 } };
    } else {
      colorSpec = { color: 'spectrum' };
    }

    const spec = {};
    if (style === 'cartoon') spec.cartoon = { ...colorSpec };
    else if (style === 'stick') spec.stick = { ...colorSpec, radius: 0.18 };
    else if (style === 'sphere') spec.sphere = { ...colorSpec, scale: 0.35 };
    else if (style === 'line') spec.line = { ...colorSpec };

    viewer.setStyle({}, spec);
    if (surface) {
      viewer.addSurface('VDW', { opacity: 0.65, color: 'white' });
    }
    viewer.render();
  };

  useEffect(() => {
    let cancelled = false;
    setError('');
    (async () => {
      try {
        const mod = await import('3dmol');
        const $3Dmol = mod.default || mod;
        if (cancelled || !hostRef.current) return;
        hostRef.current.innerHTML = '';
        const bg = theme === 'dark' ? '#0d1520' : '#f8fafc';
        const viewer = $3Dmol.createViewer(hostRef.current, { backgroundColor: bg });
        viewer.addModel(data.content || '', data.format || 'pdb');
        applyStyle(viewer, styleMode, colorMode, showSurface);
        viewer.zoomTo();
        viewer.render();
        viewerRef.current = viewer;
      } catch (err) {
        if (!cancelled) setError(err?.message || 'Unable to initialize 3Dmol.js WebGL viewer.');
      }
    })();

    return () => {
      cancelled = true;
      if (viewerRef.current) {
        try {
          viewerRef.current.spin(false);
          viewerRef.current.clear();
        } catch {
          /* ignore */
        }
        viewerRef.current = null;
      }
    };
  }, [artifact.id, data.content, data.format]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      if (viewerRef.current) {
        try {
          viewerRef.current.resize();
          viewerRef.current.render();
        } catch {
          /* ignore */
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!viewerRef.current) return;
    viewerRef.current.setBackgroundColor(theme === 'dark' ? '#0d1520' : '#f8fafc');
    applyStyle(viewerRef.current, styleMode, colorMode, showSurface);
  }, [styleMode, colorMode, showSurface, theme]);

  useEffect(() => {
    if (!viewerRef.current) return;
    viewerRef.current.spin(spinning ? 'y' : false);
  }, [spinning]);

  const handleReset = () => {
    if (!viewerRef.current) return;
    viewerRef.current.zoomTo();
    viewerRef.current.render();
  };

  const handleDownload = () => {
    const blob = new Blob([data.content || ''], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.name || `structure.${data.format || 'pdb'}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Box size={17} color="var(--accent)" /> {artifact.name}
          </h2>
          <p className="wb-card-sub">{data.title || '3D protein structure viewer (3Dmol.js, BSD-3-Clause)'}</p>
        </div>
        <div className="inline-row">
          <button
            className="btn btn-sm btn-primary"
            onClick={() => onRunPlugin('struct-align', { target: [artifact.id] })}
          >
            <GitCompare size={13} /> Align Structure (Kabsch)
          </button>
          <button className="btn btn-sm" onClick={handleDownload}>
            <Download size={13} /> {(data.format || 'pdb').toUpperCase()}
          </button>
        </div>
      </div>

      <div className="stat-row">
        <div className="stat-pill">
          <div className="stat-pill-lbl">Format</div>
          <div className="stat-pill-val" style={{ textTransform: 'uppercase' }}>{data.format || 'pdb'}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Chains</div>
          <div className="stat-pill-val">{(data.chains || []).join(', ') || '—'}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Residues</div>
          <div className="stat-pill-val">{(data.residue_count || 0).toLocaleString()}</div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-lbl">Atoms</div>
          <div className="stat-pill-val">{(data.atom_count || 0).toLocaleString()}</div>
        </div>
      </div>

      <div className="inline-row" style={{ marginBottom: 10 }}>
        <select className="select" style={{ maxWidth: 140 }} value={styleMode} onChange={(e) => setStyleMode(e.target.value)}>
          <option value="cartoon">Cartoon</option>
          <option value="stick">Stick</option>
          <option value="sphere">Sphere</option>
          <option value="line">Wireframe</option>
        </select>

        <select className="select" style={{ maxWidth: 195 }} value={colorMode} onChange={(e) => setColorMode(e.target.value)}>
          <option value="spectrum">Color: Spectrum (N→C)</option>
          <option value="chain">Color: Chain (Superposition)</option>
          <option value="ss">Color: Secondary Structure</option>
          <option value="bfactor">Color: B-Factor / pLDDT</option>
        </select>

        <label className="inline-row" style={{ fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
          <input type="checkbox" checked={showSurface} onChange={(e) => setShowSurface(e.target.checked)} />
          Surface
        </label>

        <button className="btn btn-sm" onClick={() => setSpinning((s) => !s)}>
          {spinning ? <Pause size={12} /> : <Play size={12} />} {spinning ? 'Pause' : 'Spin'}
        </button>

        <button className="btn btn-sm" onClick={handleReset} title="Reset camera">
          <RotateCcw size={12} /> Reset
        </button>
      </div>

      {error && (
        <div style={{ padding: 10, borderRadius: 6, background: 'var(--amber-soft)', color: 'var(--amber)', marginBottom: 10, fontSize: 12 }}>
          {error}
        </div>
      )}

      <div
        ref={hostRef}
        style={{
          position: 'relative',
          width: '100%',
          height: 460,
          border: '1px solid var(--border)',
          borderRadius: 8,
          overflow: 'hidden',
        }}
      />
      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 8 }}>
        Drag to rotate · Scroll to zoom · Right-drag to pan · For superposed structures from <code>struct-align</code>, use <strong>Color: Chain</strong> (Chain A = target, Chain B = superposed mobile).
      </div>
    </div>
  );
}
