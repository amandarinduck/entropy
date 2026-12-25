import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlignLeft,
  BookOpen,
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
  FolderPlus,
  GitBranch,
  Globe,
  Layers,
  Moon,
  Plus,
  Puzzle,
  StopCircle,
  Sun,
  Terminal,
  Trash2,
  Upload,
  X,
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

function isDemoProject(p) {
  return Boolean(p?.is_demo || p?.name === 'Demo Lab Project');
}

export default function App() {
  const [projects, setProjects] = useState([]);
  const [userPid, setUserPid] = useState(null);
  const [tree, setTree] = useState({ folders: [], artifacts: [] });
  const [plugins, setPlugins] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [health, setHealth] = useState(null);

  const [mode, setMode] = useState('workspace'); // workspace | demo | de_setup | public | plugins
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
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectDesc, setNewProjectDesc] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [toast, setToast] = useState(null);
  const termSeqRef = useRef(0);

  const demoProject = useMemo(() => projects.find(isDemoProject) || null, [projects]);
  const userProjects = useMemo(() => projects.filter((p) => !isDemoProject(p)), [projects]);
  const activePid = useMemo(() => {
    if (mode === 'demo') return demoProject?.id || null;
    return userPid || userProjects[0]?.id || demoProject?.id || null;
  }, [mode, demoProject, userPid, userProjects]);
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activePid) || null,
    [projects, activePid],
  );
  const isFileViewMode = mode === 'workspace' || mode === 'demo';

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
        const firstUser = projs.find((p) => !isDemoProject(p));
        if (firstUser) {
          setUserPid(firstUser.id);
        } else if (projs.length) {
          setUserPid(projs[0].id);
        }
        await loadPlugins();
      } catch (err) {
        notify(`Backend unreachable: ${err.message}`, true);
      }
    })();
  }, [loadPlugins, notify]);

  useEffect(() => {
    if (!activePid) {
      setTree({ folders: [], artifacts: [] });
      setJobs([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const t = await loadTree(activePid);
      await loadJobs(activePid);
      if (cancelled) return;
      if (mode === 'demo' && t?.artifacts?.length) {
        const preferred = t.artifacts.find((a) => a.artifact_type === 'genbank') || t.artifacts[0];
        setSelectedAid((prev) => (prev && t.artifacts.some((a) => a.id === prev) ? prev : preferred.id));
      }
    })();
    return () => {
      cancelled = true;
    };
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
    } else {
      setViewPayload(null);
      setLineage(null);
    }
  }, [activePid, selectedAid, refreshArtifactView]);

  const switchMode = (nextMode) => {
    const leavingDemo = mode === 'demo' && nextMode !== 'demo';
    const enteringDemo = mode !== 'demo' && nextMode === 'demo';
    if (leavingDemo || enteringDemo) {
      setSelectedAid(null);
      setViewPayload(null);
      setLineage(null);
      setActiveJobId(null);
      setTreeFilter('');
    }
    setMode(nextMode);
  };

  const handleCreateProject = async (e) => {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (!trimmed) return;
    setCreatingProject(true);
    try {
      const created = await api.createProject(trimmed, newProjectDesc.trim());
      setProjects((prev) => [created, ...prev]);
      setUserPid(created.id);
      setSelectedAid(null);
      setViewPayload(null);
      setLineage(null);
      setActiveJobId(null);
      setMode('workspace');
      setNewProjectOpen(false);
      setNewProjectName('');
      setNewProjectDesc('');
      notify(`Created project "${created.name}"`);
    } catch (err) {
      notify(err.message, true);
    } finally {
      setCreatingProject(false);
    }
  };

  const handleDeleteProject = async () => {
    if (!activeProject || isDemoProject(activeProject) || userProjects.length <= 1) return;
    if (!window.confirm(`Delete project "${activeProject.name}" and all its managed files?`)) return;
    try {
      await api.deleteProject(activeProject.id);
      const remaining = projects.filter((p) => p.id !== activeProject.id);
      setProjects(remaining);
      const nextUser = remaining.find((p) => !isDemoProject(p));
      setUserPid(nextUser ? nextUser.id : null);
      setSelectedAid(null);
      setViewPayload(null);
      setLineage(null);
      notify(`Deleted project "${activeProject.name}"`);
    } catch (err) {
      notify(err.message, true);
    }
  };

  const handleCreateFolder = async (e) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed || !activePid) return;
    try {
      await api.createFolder(activePid, trimmed);
      await loadTree(activePid);
      setNewFolderName('');
      setNewFolderOpen(false);
      notify(`Created folder "${trimmed}"`);
    } catch (err) {
      notify(err.message, true);
    }
  };

  const handleImport = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !activePid) return;
    try {
      const art = await api.importFile(activePid, file);
      await loadTree(activePid);
      setSelectedAid(art.id);
      if (!isFileViewMode) setMode('workspace');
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
          <button className={`wb-nav-pill ${mode === 'workspace' ? 'active' : ''}`} onClick={() => switchMode('workspace')}>
            <Database size={13} /> Workspace
          </button>
          <button className={`wb-nav-pill ${mode === 'de_setup' ? 'active' : ''}`} onClick={() => switchMode('de_setup')}>
            <FlaskConical size={13} /> DE Setup
          </button>
          <button className={`wb-nav-pill ${mode === 'public' ? 'active' : ''}`} onClick={() => switchMode('public')}>
            <Globe size={13} /> Public Data
          </button>
          <button className={`wb-nav-pill ${mode === 'plugins' ? 'active' : ''}`} onClick={() => switchMode('plugins')}>
            <Puzzle size={13} /> Plugins ({plugins.length})
          </button>
          {demoProject && (
            <button
              className={`wb-nav-pill ${mode === 'demo' ? 'active' : ''}`}
              onClick={() => switchMode('demo')}
              title="Browse the built-in Demo Lab Project"
            >
              <BookOpen size={13} /> Demo
            </button>
          )}
        </nav>

        <div className="wb-topbar-actions">
          <div className="inline-row" style={{ gap: 4 }}>
            <select
              className="select"
              style={{ width: 168 }}
              aria-label="Active workspace project"
              value={userPid || userProjects[0]?.id || ''}
              onChange={(e) => {
                setUserPid(e.target.value);
                setSelectedAid(null);
                setViewPayload(null);
                setLineage(null);
                if (mode === 'demo') setMode('workspace');
              }}
            >
              {userProjects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <button
              className="btn btn-sm"
              onClick={() => setNewProjectOpen(true)}
              title="Create new project"
              aria-label="Create new project"
            >
              <Plus size={13} /> New
            </button>
            {mode !== 'demo' && userProjects.length > 1 && activeProject && !isDemoProject(activeProject) && (
              <button
                className="btn-icon"
                onClick={handleDeleteProject}
                title={`Delete project "${activeProject.name}"`}
                aria-label="Delete current project"
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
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
      <div className={`wb-main ${!isFileViewMode ? 'no-inspector' : ''} ${terminalOpen ? 'with-terminal' : ''}`}>
        {/* Left Sidebar: Project Tree */}
        <aside className="wb-sidebar">
          <div className="panel-head">
            <div className="inline-row" style={{ gap: 6, minWidth: 0 }}>
              <span className="panel-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {mode === 'demo' ? 'Demo Files' : activeProject?.name || 'Project Files'}
              </span>
              {mode === 'demo' && <span className="badge badge-teal">Demo</span>}
            </div>
            <div className="inline-row" style={{ gap: 4 }}>
              {mode !== 'demo' && activePid && (
                <button
                  className="btn-icon"
                  title="New folder"
                  aria-label="New folder"
                  onClick={() => setNewFolderOpen((o) => !o)}
                >
                  <FolderPlus size={13} />
                </button>
              )}
              <span className="badge badge-neutral">{(tree.artifacts || []).length}</span>
            </div>
          </div>
          {newFolderOpen && mode !== 'demo' && (
            <form onSubmit={handleCreateFolder} className="wb-sidebar-tools" style={{ gap: 4, borderBottom: '1px solid var(--border)' }}>
              <input
                className="input"
                placeholder="Folder name..."
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                autoFocus
              />
              <button type="submit" className="btn btn-sm btn-primary">Add</button>
            </form>
          )}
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
                        className={`tree-item ${selectedAid === a.id && isFileViewMode ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedAid(a.id);
                          if (!isFileViewMode) setMode('workspace');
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
                    className={`tree-item ${selectedAid === a.id && isFileViewMode ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedAid(a.id);
                      if (!isFileViewMode) setMode('workspace');
                    }}
                  >
                    {artifactIcon(a.artifact_type)}
                    <span className="tree-item-name" title={a.name}>{a.name}</span>
                  </div>
                ))}
              </div>
            )}

            {(tree.artifacts || []).length === 0 && (tree.folders || []).length === 0 && (
              <div style={{ padding: '18px 12px', fontSize: 12, color: 'var(--text-muted)', textAlign: 'center' }}>
                No files in this project yet.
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
                <div className="empty-state" style={{ padding: '44px 24px', gap: 12 }}>
                  <Dna size={32} strokeWidth={1.5} color="var(--accent)" />
                  <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-primary)' }}>
                    {activeProject?.name || 'Workspace'}
                  </div>
                  <div style={{ maxWidth: 440, textAlign: 'center', lineHeight: 1.5 }}>
                    {(tree.artifacts || []).length === 0
                      ? activeProject?.description ||
                        'Start by importing local sequences, traces, structures, or tables, pulling from Public Data, or exploring the built-in Demo tab.'
                      : 'Select a file from the left tree, import data, or pull from Public Data.'}
                  </div>
                  <div className="inline-row" style={{ marginTop: 6, flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
                    <button className="btn btn-sm btn-primary" onClick={() => fileInputRef.current?.click()}>
                      <Upload size={13} /> Import File
                    </button>
                    <button className="btn btn-sm" onClick={() => switchMode('public')}>
                      <Globe size={13} /> Public Data
                    </button>
                    <button className="btn btn-sm" onClick={() => setNewProjectOpen(true)}>
                      <Plus size={13} /> New Project
                    </button>
                    {demoProject && mode !== 'demo' && (
                      <button className="btn btn-sm" onClick={() => switchMode('demo')}>
                        <BookOpen size={13} /> Explore Demo
                      </button>
                    )}
                  </div>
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
        {isFileViewMode && (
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

      {newProjectOpen && (
        <div className="modal-backdrop" onClick={() => setNewProjectOpen(false)}>
          <div className="modal-box" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="inline-row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 15 }}>Create New Project</h3>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  Starts a blank workspace with its own file tree, provenance DAG, and job history.
                </div>
              </div>
              <button className="btn-icon" onClick={() => setNewProjectOpen(false)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateProject}>
              <div className="form-field">
                <label className="form-label">
                  Project Name <span style={{ color: 'var(--red)' }}>*</span>
                </label>
                <input
                  className="input"
                  placeholder="e.g., E. coli RNA-seq Screen"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  maxLength={120}
                  required
                  autoFocus
                />
              </div>
              <div className="form-field">
                <label className="form-label">Description (optional)</label>
                <textarea
                  className="input"
                  rows={3}
                  placeholder="Organism, sequencing technology, or experimental notes..."
                  value={newProjectDesc}
                  onChange={(e) => setNewProjectDesc(e.target.value)}
                  maxLength={500}
                  style={{ resize: 'vertical' }}
                />
              </div>
              <div className="inline-row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                <button type="button" className="btn btn-sm" onClick={() => setNewProjectOpen(false)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-sm btn-primary"
                  disabled={creatingProject || !newProjectName.trim()}
                >
                  <Plus size={13} /> {creatingProject ? 'Creating...' : 'Create Project'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {toast && <div className={`toast ${toast.isError ? 'error' : ''}`}>{toast.msg}</div>}
    </div>
  );
}
