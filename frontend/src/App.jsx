import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlignLeft,
  Box,
  ChevronDown,
  ChevronRight,
  Database,
  Dna,
  FileCode2,
  FileSpreadsheet,
  FlaskConical,
  Folder,
  FolderOpen,
  GitBranch,
  Globe,
  Layers,
  Moon,
  Puzzle,
  StopCircle,
  Sun,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from './api.js';
import SequenceViewer from './components/SequenceViewer.jsx';
import SangerViewer from './components/SangerViewer.jsx';
import MsaViewer from './components/MsaViewer.jsx';
import TreeViewer from './components/TreeViewer.jsx';
import DeDashboard from './components/DeDashboard.jsx';
import PublicDataBrowser from './components/PublicDataBrowser.jsx';
import PluginCatalog from './components/PluginCatalog.jsx';
import PluginRunForm from './components/PluginRunForm.jsx';
import HtmlReportViewer from './components/HtmlReportViewer.jsx';
import TableViewer from './components/TableViewer.jsx';
import ProvenanceDag from './components/ProvenanceDag.jsx';
import TerminalSideView from './components/TerminalSideView.jsx';
import VariantTrackViewer from './components/VariantTrackViewer.jsx';
import IgvAlignmentViewer from './components/IgvAlignmentViewer.jsx';
import ContrastBuilder from './components/ContrastBuilder.jsx';
import Structure3DViewer from './components/Structure3DViewer.jsx';

function artifactIcon(type) {
  if (['fasta', 'protein_fasta', 'genbank'].includes(type)) return <Dna size={14} color="var(--accent)" />;
  if (['structure_pdb', 'structure_cif'].includes(type)) return <Box size={14} color="#0284c7" />;
  if (['sanger_ab1', 'sanger_scf'].includes(type)) return <Activity size={14} color="var(--blue)" />;
  if (type === 'msa') return <AlignLeft size={14} color="#0284c7" />;
  if (type === 'newick') return <GitBranch size={14} color="#15803d" />;
  if (type === 'deg_table') return <FileSpreadsheet size={14} color="#dc2626" />;
  if (type === 'html_report') return <FileCode2 size={14} color="#b45309" />;
  return <Layers size={14} color="var(--text-muted)" />;
}

function statusBadgeClass(status) {
  if (status === 'succeeded') return 'badge-green';
  if (status === 'failed') return 'badge-red';
  if (status === 'running' || status === 'resolving_env' || status === 'parsing_outputs') return 'badge-blue';
  if (status === 'cancelled') return 'badge-amber';
  return 'badge-neutral';
}

export default function App() {
  const [projects, setProjects] = useState([]);
  const [activePid, setActivePid] = useState(null);
  const [tree, setTree] = useState({ folders: [], artifacts: [] });
  const [plugins, setPlugins] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [health, setHealth] = useState(null);

  const [mode, setMode] = useState('workspace'); // workspace | plugins | public
  const [selectedAid, setSelectedAid] = useState(null);
  const [viewPayload, setViewPayload] = useState(null);
  const [lineage, setLineage] = useState(null);
  const [loadingView, setLoadingView] = useState(false);

  const [collapsedFolders, setCollapsedFolders] = useState({});
  const [treeFilter, setTreeFilter] = useState('');
  const [jobsOpen, setJobsOpen] = useState(true);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem('entropy_theme') || 'light');
  const [terminalEvents, setTerminalEvents] = useState([]);
  const [activeJobId, setActiveJobId] = useState(null);
  const [jobLogs, setJobLogs] = useState({});
  const [modalPlugin, setModalPlugin] = useState(null); // { rec, initialInputs }
  const [toast, setToast] = useState(null);
  const termSeqRef = useRef(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('entropy_theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const fileInputRef = useRef(null);
  const unsubsRef = useRef({});

  const notify = useCallback((msg, isError = false) => {
    setToast({ msg, isError });
    setTimeout(() => setToast((t) => (t?.msg === msg ? null : t)), 3800);
  }, []);

  const loadPlugins = useCallback(async () => {
    try {
      setPlugins(await api.listPlugins());
    } catch (err) {
      notify(err.message, true);
    }
  }, [notify]);

  const loadTree = useCallback(async (pid) => {
    if (!pid) return;
    try {
      const data = await api.getTree(pid);
      setTree(data);
      return data;
    } catch (err) {
      notify(err.message, true);
    }
  }, [notify]);

  const loadJobs = useCallback(async (pid) => {
    if (!pid) return;
    try {
      setJobs(await api.listJobs(pid));
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [h, projs] = await Promise.all([api.health(), api.listProjects()]);
        setHealth(h);
        setProjects(projs);
        if (projs.length) {
          setActivePid(projs[0].id);
        }
        await loadPlugins();
      } catch (err) {
        notify(`Backend unreachable: ${err.message}`, true);
      }
    })();
  }, [loadPlugins, notify]);

  useEffect(() => {
    if (!activePid) return;
    (async () => {
      const t = await loadTree(activePid);
      await loadJobs(activePid);
      if (t?.artifacts?.length && !selectedAid) {
        const preferred = t.artifacts.find((a) => a.artifact_type === 'genbank') || t.artifacts[0];
        setSelectedAid(preferred.id);
      }
    })();
  }, [activePid]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshArtifactView = useCallback(async (pid, aid) => {
    if (!pid || !aid) return;
    setLoadingView(true);
    try {
      const [payload, lin] = await Promise.all([api.viewArtifact(pid, aid), api.getLineage(pid, aid)]);
      setViewPayload(payload);
      setLineage(lin);
    } catch (err) {
      notify(err.message, true);
      setViewPayload(null);
    } finally {
      setLoadingView(false);
    }
  }, [notify]);

  useEffect(() => {
    if (activePid && selectedAid) {
      refreshArtifactView(activePid, selectedAid);
    }
  }, [activePid, selectedAid, refreshArtifactView]);

  const handleImport = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !activePid) return;
    try {
      const art = await api.importFile(activePid, file);
      await loadTree(activePid);
      setSelectedAid(art.id);
      setMode('workspace');
      notify(`Imported ${art.name}`);
    } catch (err) {
      notify(err.message, true);
    } finally {
      e.target.value = '';
    }
  };

  const handleDeleteArtifact = async (aid, name) => {
    try {
      await api.deleteArtifact(activePid, aid);
      if (selectedAid === aid) {
        setSelectedAid(null);
        setViewPayload(null);
      }
      await loadTree(activePid);
      notify(`Deleted ${name}`);
    } catch (err) {
      notify(err.message, true);
    }
  };

  const openPluginModal = (pluginId, initialInputs = {}, initialParams = {}) => {
    const rec = plugins.find((p) => p.manifest.id === pluginId);
    if (!rec) return notify(`Plugin '${pluginId}' not found`, true);
    setModalPlugin({ rec, initialInputs, initialParams });
  };

  const handleSubmitJob = async (pluginId, inputs, params) => {
    const rec = plugins.find((p) => p.manifest.id === pluginId);
    setModalPlugin(null);
    if (rec?.manifest.runtime.backend === 'external_gui') {
      const aids = Object.values(inputs).flat();
      try {
        await api.launchViewer(pluginId, aids);
        notify(`Launched ${rec.manifest.name}`);
      } catch (err) {
        notify(err.message, true);
      }
      return;
    }

    try {
      const job = await api.submitJob(activePid, pluginId, inputs, params);
      setJobsOpen(true);
      setActiveJobId(job.id);
      setJobLogs((prev) => ({ ...prev, [job.id]: `[queued] ${pluginId}...\n` }));
      await loadJobs(activePid);

      const pushTerm = (type, text, extra = {}) => {
        termSeqRef.current += 1;
        setTerminalEvents((prev) => [
          ...prev.slice(-999),
          { id: `ev-${termSeqRef.current}`, jobId: job.id, pluginId, type, text, ...extra },
        ]);
      };
      pushTerm('status', `queued ${pluginId} (${job.id})`);

      if (unsubsRef.current[job.id]) unsubsRef.current[job.id]();
      unsubsRef.current[job.id] = api.subscribeJob(job.id, async (ev) => {
        if (ev.type === 'command') {
          const cmd = ev.command_str || (ev.argv || []).join(' ');
          pushTerm('command', cmd, { env: ev.env });
          setJobLogs((prev) => ({
            ...prev,
            [job.id]: `${prev[job.id] || ''}$ ${cmd}\n`,
          }));
        } else if (ev.type === 'log') {
          pushTerm(ev.stream === 'stderr' ? 'stderr' : 'stdout', ev.line);
          setJobLogs((prev) => ({
            ...prev,
            [job.id]: `${prev[job.id] || ''}${ev.line}\n`,
          }));
        } else if (ev.type === 'status') {
          pushTerm('status', `status: ${ev.status}`);
          setJobLogs((prev) => ({
            ...prev,
            [job.id]: `${prev[job.id] || ''}[status] ${ev.status}\n`,
          }));
          await loadJobs(activePid);
          if (['succeeded', 'failed', 'cancelled'].includes(ev.status)) {
            await loadTree(activePid);
            if (ev.status === 'succeeded') notify(`Job finished: ${pluginId}`);
            else if (ev.status === 'failed') notify(`Job failed: ${ev.error || pluginId}`, true);
          }
        }
      });
    } catch (err) {
      notify(err.message, true);
    }
  };

  const groupedTree = useMemo(() => {
    const q = treeFilter.trim().toLowerCase();
    const arts = (tree.artifacts || []).filter((a) => !q || a.name.toLowerCase().includes(q) || a.artifact_type.toLowerCase().includes(q));
    const folderMap = {};
    (tree.folders || []).forEach((f) => {
      folderMap[f.id] = { folder: f, items: [] };
    });
    const ungrouped = [];
    arts.forEach((a) => {
      if (a.folder_id && folderMap[a.folder_id]) folderMap[a.folder_id].items.push(a);
      else ungrouped.push(a);
    });
    return { groups: Object.values(folderMap), ungrouped };
  }, [tree, treeFilter]);

  const selectedArtifact = useMemo(
    () => (tree.artifacts || []).find((a) => a.id === selectedAid) || null,
    [tree.artifacts, selectedAid],
  );

  const compatiblePlugins = useMemo(() => {
    if (!selectedArtifact) return [];
    return plugins.filter((p) =>
      (p.manifest.inputs || []).some((inp) => inp.artifact_types.includes(selectedArtifact.artifact_type)),
    );
  }, [plugins, selectedArtifact]);

  const activeJob = jobs.find((j) => j.id === activeJobId) || jobs[0] || null;

  return (
    <div className={`wb-shell ${jobsOpen ? '' : 'jobs-collapsed'}`}>
      {/* Top Bar */}
      <header className="wb-topbar">
        <div className="wb-brand">
          <div className="wb-logo"><Dna size={16} /></div>
          <div>
            <h1>Entropy</h1>
            <div className="wb-brand-sub">FOSS Linux Suite · v{health?.version || '0.1.0'}</div>
          </div>
        </div>

        <nav className="wb-nav-pills">
          <button className={`wb-nav-pill ${mode === 'workspace' ? 'active' : ''}`} onClick={() => setMode('workspace')}>
            <Database size={13} /> Workspace
          </button>
          <button className={`wb-nav-pill ${mode === 'de_setup' ? 'active' : ''}`} onClick={() => setMode('de_setup')}>
            <FlaskConical size={13} /> DE Setup
          </button>
          <button className={`wb-nav-pill ${mode === 'public' ? 'active' : ''}`} onClick={() => setMode('public')}>
            <Globe size={13} /> Public Data
          </button>
          <button className={`wb-nav-pill ${mode === 'plugins' ? 'active' : ''}`} onClick={() => setMode('plugins')}>
            <Puzzle size={13} /> Plugins ({plugins.length})
          </button>
        </nav>

        <div className="wb-topbar-actions">
          <select
            className="select"
            style={{ width: 175 }}
            value={activePid || ''}
            onChange={(e) => {
              setActivePid(e.target.value);
              setSelectedAid(null);
              setViewPayload(null);
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <input ref={fileInputRef} type="file" hidden onChange={handleImport} />
          <button
            className="btn btn-sm"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Toggle color theme"
          >
            {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>
          <button
            className={`btn btn-sm ${terminalOpen ? 'btn-term-active' : ''}`}
            onClick={() => setTerminalOpen((o) => !o)}
            title="Toggle optional plugin command terminal"
          >
            <Terminal size={13} /> Terminal
          </button>
          <button className="btn btn-sm btn-primary" onClick={() => fileInputRef.current?.click()}>
            <Upload size={13} /> Import File
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className={`wb-main ${mode !== 'workspace' ? 'no-inspector' : ''} ${terminalOpen ? 'with-terminal' : ''}`}>
        {/* Left Sidebar: Project Tree */}
        <aside className="wb-sidebar">
          <div className="panel-head">
            <span className="panel-title">Project Files</span>
            <span className="badge badge-neutral">{(tree.artifacts || []).length}</span>
          </div>
          <div className="wb-sidebar-tools">
            <input
              className="input"
              placeholder="Filter files or type..."
              value={treeFilter}
              onChange={(e) => setTreeFilter(e.target.value)}
            />
          </div>
          <div className="tree-scroll">
            {groupedTree.groups.map(({ folder, items }) => {
              const isCollapsed = collapsedFolders[folder.id];
              return (
                <div key={folder.id} style={{ marginBottom: 4 }}>
                  <div
                    className="tree-folder-head"
                    onClick={() => setCollapsedFolders((prev) => ({ ...prev, [folder.id]: !isCollapsed }))}
                  >
                    {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    {isCollapsed ? <Folder size={13} /> : <FolderOpen size={13} color="var(--accent)" />}
                    <span style={{ flex: 1 }}>{folder.name}</span>
                    <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{items.length}</span>
                  </div>
                  {!isCollapsed &&
                    items.map((a) => (
                      <div
                        key={a.id}
                        className={`tree-item ${selectedAid === a.id && mode === 'workspace' ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedAid(a.id);
                          setMode('workspace');
                        }}
                      >
                        {artifactIcon(a.artifact_type)}
                        <span className="tree-item-name" title={a.name}>{a.name}</span>
                      </div>
                    ))}
                </div>
              );
            })}

            {groupedTree.ungrouped.length > 0 && (
              <div>
                <div className="tree-folder-head" style={{ cursor: 'default' }}>
                  <FolderOpen size={13} />
                  <span>Unfiled</span>
                </div>
                {groupedTree.ungrouped.map((a) => (
                  <div
                    key={a.id}
                    className={`tree-item ${selectedAid === a.id && mode === 'workspace' ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedAid(a.id);
                      setMode('workspace');
                    }}
                  >
                    {artifactIcon(a.artifact_type)}
                    <span className="tree-item-name" title={a.name}>{a.name}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* Center Workspace */}
        <main className="wb-center">
          <div className="wb-viewer-scroll">
            {mode === 'de_setup' ? (
              <ContrastBuilder
                projectId={activePid}
                artifacts={tree.artifacts || []}
                notify={notify}
                onSavedArtifact={async () => {
                  await loadTree(activePid);
                }}
                onLaunchDE={(pluginId, inputs, params) => {
                  setTerminalOpen(true);
                  handleSubmitJob(pluginId, inputs, params);
                }}
              />
            ) : mode === 'public' ? (
              <PublicDataBrowser
                projectId={activePid}
                notify={notify}
                onFetched={async (art) => {
                  await loadTree(activePid);
                  setSelectedAid(art.id);
                  setMode('workspace');
                }}
              />
            ) : mode === 'plugins' ? (
              <PluginCatalog
                plugins={plugins}
                onRefresh={loadPlugins}
                onRunPlugin={openPluginModal}
                notify={notify}
              />
            ) : loadingView ? (
              <div className="wb-card"><div className="empty-state">Loading artifact...</div></div>
            ) : !viewPayload ? (
              <div className="wb-card">
                <div className="empty-state">
                  <Dna size={30} strokeWidth={1.5} />
                  <div>Select a file from the left tree, import data, or pull from Public Data.</div>
                </div>
              </div>
            ) : viewPayload.kind === 'sequence' ? (
              <SequenceViewer
                projectId={activePid}
                artifact={viewPayload.artifact}
                data={viewPayload.data}
                editCount={viewPayload.edit_count}
                onRefresh={() => refreshArtifactView(activePid, viewPayload.artifact.id)}
                onRunPlugin={openPluginModal}
                notify={notify}
              />
            ) : viewPayload.kind === 'sanger_trace' ? (
              <SangerViewer artifact={viewPayload.artifact} data={viewPayload.data} />
            ) : viewPayload.kind === 'msa' ? (
              <MsaViewer artifact={viewPayload.artifact} data={viewPayload.data} onRunPlugin={openPluginModal} />
            ) : viewPayload.kind === 'phylotree' ? (
              <TreeViewer artifact={viewPayload.artifact} data={viewPayload.data} />
            ) : viewPayload.kind === 'de_dashboard' ? (
              <DeDashboard artifact={viewPayload.artifact} data={viewPayload.data} />
            ) : viewPayload.kind === 'structure_3d' ? (
              <Structure3DViewer
                artifact={viewPayload.artifact}
                data={viewPayload.data}
                theme={theme}
                onRunPlugin={openPluginModal}
              />
            ) : viewPayload.kind === 'igv' ? (
              <IgvAlignmentViewer artifact={viewPayload.artifact} data={viewPayload.data} onRunPlugin={openPluginModal} />
            ) : viewPayload.kind === 'html_report' ? (
              <HtmlReportViewer artifact={viewPayload.artifact} data={viewPayload.data} />
            ) : viewPayload.kind === 'table' && viewPayload.artifact.artifact_type === 'vcf' ? (
              <VariantTrackViewer artifact={viewPayload.artifact} data={viewPayload.data} onRunPlugin={openPluginModal} />
            ) : viewPayload.kind === 'table' ? (
              <TableViewer artifact={viewPayload.artifact} data={viewPayload.data} />
            ) : (
              <div className="wb-card">
                <h2 className="wb-card-title">{viewPayload.artifact.name}</h2>
                <p className="wb-card-sub">
                  Raw artifact ({(viewPayload.data.size_bytes || 0).toLocaleString()} bytes). Run a compatible plugin from the right inspector or launch an external viewer.
                </p>
              </div>
            )}
          </div>
        </main>

        {/* Right Inspector */}
        {mode === 'workspace' && (
          <aside className="wb-inspector">
            <div className="panel-head">
              <span className="panel-title">Inspector</span>
              {selectedArtifact && (
                <button
                  className="btn-icon"
                  title="Delete artifact"
                  onClick={() => handleDeleteArtifact(selectedArtifact.id, selectedArtifact.name)}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
            <div className="inspector-scroll">
              {!selectedArtifact ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No file selected.</div>
              ) : (
                <>
                  <section>
                    <div className="panel-title" style={{ marginBottom: 8 }}>Metadata</div>
                    <div className="kv-list">
                      <span className="kv-k">Name</span>
                      <span className="kv-v">{selectedArtifact.name}</span>
                      <span className="kv-k">Type</span>
                      <span className="kv-v">{selectedArtifact.artifact_type}</span>
                      <span className="kv-k">Tech</span>
                      <span className="kv-v">{selectedArtifact.seq_tech}</span>
                      <span className="kv-k">Storage</span>
                      <span className="kv-v">{selectedArtifact.storage_mode}</span>
                      <span className="kv-k">Size</span>
                      <span className="kv-v">{selectedArtifact.size_bytes.toLocaleString()} B</span>
                      {selectedArtifact.sha256 && (
                        <>
                          <span className="kv-k">SHA-256</span>
                          <span className="kv-v">{selectedArtifact.sha256.slice(0, 14)}…</span>
                        </>
                      )}
                      {selectedArtifact.metadata?.source_db && (
                        <>
                          <span className="kv-k">Source DB</span>
                          <span className="kv-v">{selectedArtifact.metadata.source_db}</span>
                        </>
                      )}
                    </div>
                  </section>

                  <section>
                    <div className="panel-title" style={{ marginBottom: 8 }}>Compatible Plugins</div>
                    {compatiblePlugins.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No plugins accept this type yet.</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {compatiblePlugins.slice(0, 8).map((p) => {
                          const firstInp = p.manifest.inputs.find((i) => i.artifact_types.includes(selectedArtifact.artifact_type));
                          return (
                            <button
                              key={p.manifest.id}
                              className="btn btn-sm"
                              style={{ justifyContent: 'space-between' }}
                              onClick={() =>
                                openPluginModal(p.manifest.id, firstInp ? { [firstInp.name]: [selectedArtifact.id] } : {})
                              }
                            >
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {p.manifest.name}
                              </span>
                              <span className={`badge ${p.health_status === 'ready' ? 'badge-green' : 'badge-amber'}`}>
                                {p.health_status === 'ready' ? 'run' : 'env'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  <section>
                    <div className="panel-title" style={{ marginBottom: 8 }}>Provenance Lineage</div>
                    <ProvenanceDag lineage={lineage} onSelectArtifact={(aid) => setSelectedAid(aid)} />
                  </section>
                </>
              )}
            </div>
          </aside>
        )}

        {terminalOpen && (
          <TerminalSideView
            jobs={jobs}
            activeJobId={activeJob?.id || null}
            onSelectJob={(jid) => setActiveJobId(jid)}
            liveEvents={terminalEvents}
            onClearLive={() => setTerminalEvents([])}
            onCancelJob={async (jid) => {
              await api.cancelJob(jid);
              loadJobs(activePid);
            }}
            onClose={() => setTerminalOpen(false)}
          />
        )}
      </div>

      {/* Bottom Jobs Drawer */}
      <footer className="wb-jobs">
        <div className="jobs-head" onClick={() => setJobsOpen((o) => !o)}>
          <div className="inline-row">
            {jobsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className="panel-title">Jobs &amp; Live Logs</span>
            <span className="badge badge-neutral">{jobs.length}</span>
          </div>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            Loopback API · FOSS strict mode
          </span>
        </div>

        {jobsOpen && (
          <div className="jobs-body">
            <div className="jobs-list">
              {jobs.length === 0 ? (
                <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>No jobs run yet.</div>
              ) : (
                jobs.map((j) => (
                  <div
                    key={j.id}
                    className={`job-row ${activeJob?.id === j.id ? 'active' : ''}`}
                    onClick={() => setActiveJobId(j.id)}
                  >
                    <span className={`badge ${statusBadgeClass(j.status)}`}>{j.status}</span>
                    <strong style={{ fontSize: 12 }}>{j.plugin_id}</strong>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', flex: 1, fontFamily: 'var(--font-mono)' }}>
                      v{j.plugin_version} · {j.id}
                    </span>
                    {['queued', 'running', 'resolving_env'].includes(j.status) && (
                      <button
                        className="btn-icon"
                        title="Cancel job"
                        onClick={async (e) => {
                          e.stopPropagation();
                          await api.cancelJob(j.id);
                          loadJobs(activePid);
                        }}
                      >
                        <StopCircle size={14} color="var(--red)" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
            <pre className="job-log">
              {activeJob
                ? jobLogs[activeJob.id] ||
                  `Job ${activeJob.id} (${activeJob.plugin_id})\nStatus: ${activeJob.status}\nCommand: ${(activeJob.argv || []).join(' ')}\n${activeJob.error_message ? `Error: ${activeJob.error_message}\n` : ''}${Object.keys(activeJob.metrics || {}).length ? `Metrics: ${JSON.stringify(activeJob.metrics, null, 2)}\n` : ''}`
                : 'Select a job to inspect command transcript and live SSE output.'}
            </pre>
          </div>
        )}
      </footer>

      {modalPlugin && (
        <PluginRunForm
          pluginRec={modalPlugin.rec}
          artifacts={tree.artifacts || []}
          initialInputs={modalPlugin.initialInputs}
          initialParams={modalPlugin.initialParams}
          onClose={() => setModalPlugin(null)}
          onSubmit={handleSubmitJob}
        />
      )}

      {toast && <div className={`toast ${toast.isError ? 'error' : ''}`}>{toast.msg}</div>}
    </div>
  );
}
