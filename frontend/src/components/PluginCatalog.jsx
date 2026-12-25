import React, { useMemo, useState } from 'react';
import { Play, RefreshCw, Wrench, ShieldCheck, AlertCircle, ExternalLink } from 'lucide-react';
import { api } from '../api.js';

const CATEGORY_LABELS = {
  all: 'All Categories',
  sequence_analysis: 'Sequence Analysis',
  structure_3d: '3D Structure & Alignment',
  annotation: 'Annotation',
  sanger: 'Sanger Traces',
  msa_phylo: 'MSA & Phylogenetics',
  qc_trimming: 'Read QC & Trimming',
  ngs_mapping_assembly: 'NGS Mapping & Assembly',
  transcriptomics: 'RNA-seq & DE',
  public_data: 'Public Data CLI',
  external_viewer: 'External GUI Hooks',
};

export default function PluginCatalog({ plugins, onRefresh, onRunPlugin, notify }) {
  const [cat, setCat] = useState('all');
  const [tech, setTech] = useState('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return plugins.filter((rec) => {
      const m = rec.manifest;
      if (cat !== 'all' && m.category !== cat) return false;
      if (tech !== 'all') {
        const supports = (m.inputs || []).some((inp) => inp.seq_tech.includes(tech) || inp.seq_tech.includes('any'));
        if (!supports) return false;
      }
      if (q && !`${m.name} ${m.id} ${m.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [plugins, cat, tech, search]);

  const handleProvision = async (pluginId) => {
    setBusyId(pluginId);
    try {
      const res = await api.setupPluginEnv(pluginId);
      if (res.status === 'solver_missing') {
        notify(`${res.message} — ${res.command}`, true);
      } else if (res.status === 'ok') {
        notify(`Environment ready for ${pluginId}`);
        onRefresh();
      } else {
        notify(res.message || res.stderr || 'Provisioning failed', true);
      }
    } catch (err) {
      notify(err.message, true);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <div className="wb-card" style={{ marginBottom: 14 }}>
        <div className="wb-card-header" style={{ marginBottom: 10 }}>
          <div>
            <h2 className="wb-card-title">Plugin Catalog &amp; Runners</h2>
            <p className="wb-card-sub">
              {plugins.length} FOSS plugins discovered · Enforced SPDX open-source license gate · Isolated Conda / container / GUI hooks
            </p>
          </div>
          <button className="btn btn-sm" onClick={async () => { await api.refreshPlugins(); onRefresh(); notify('Plugin catalog refreshed'); }}>
            <RefreshCw size={13} /> Rescan
          </button>
        </div>

        <div className="inline-row">
          <input
            className="input"
            style={{ maxWidth: 260 }}
            placeholder="Search plugins..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select className="select" style={{ maxWidth: 200 }} value={cat} onChange={(e) => setCat(e.target.value)}>
            {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select className="select" style={{ maxWidth: 165 }} value={tech} onChange={(e) => setTech(e.target.value)}>
            <option value="all">All technologies</option>
            <option value="illumina">Illumina (short)</option>
            <option value="ont">Oxford Nanopore</option>
            <option value="pacbio_hifi">PacBio HiFi</option>
            <option value="sanger">Sanger (AB1)</option>
          </select>
        </div>
      </div>

      <div className="plugin-grid">
        {filtered.map((rec) => {
          const m = rec.manifest;
          const isReady = rec.health_status === 'ready';
          return (
            <div className="plugin-card" key={m.id}>
              <div className="inline-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <h3>{m.name}</h3>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                    {m.id} · v{m.version}
                  </div>
                </div>
                <span className={`badge ${isReady ? 'badge-green' : 'badge-amber'}`}>
                  {isReady ? <ShieldCheck size={11} /> : <AlertCircle size={11} />}
                  {isReady ? 'Ready' : rec.health_status === 'env_missing' ? 'Needs env' : 'External'}
                </span>
              </div>

              <p>{m.description}</p>

              {m.license_note && (
                <div style={{ fontSize: 11, color: 'var(--amber)', background: 'var(--amber-soft)', padding: '5px 8px', borderRadius: 6 }}>
                  {m.license_note}
                </div>
              )}

              <div className="inline-row">
                <span className="badge badge-teal">{m.license}</span>
                <span className="badge badge-blue">{m.runtime.backend}</span>
                {m.runtime.env_group && <span className="badge badge-neutral">env: {m.runtime.env_group}</span>}
              </div>

              <div className="inline-row" style={{ justifyContent: 'space-between', marginTop: 4 }}>
                <div className="inline-row">
                  <button className="btn btn-sm btn-primary" onClick={() => onRunPlugin(m.id, {})}>
                    <Play size={12} /> {m.runtime.backend === 'external_gui' ? 'Open' : 'Run'}
                  </button>
                  {!isReady && m.runtime.backend === 'subprocess_conda' && (
                    <button
                      className="btn btn-sm"
                      disabled={busyId === m.id}
                      onClick={() => handleProvision(m.id)}
                    >
                      <Wrench size={12} /> {busyId === m.id ? 'Installing...' : 'Provision Env'}
                    </button>
                  )}
                </div>
                {m.homepage && (
                  <a href={m.homepage} target="_blank" rel="noreferrer" className="btn-icon" title="Homepage">
                    <ExternalLink size={13} />
                  </a>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
