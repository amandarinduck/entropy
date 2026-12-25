import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlignLeft,
  BookOpen,
  Box,
  ChevronDown,
  ChevronRight,
  Columns2,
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
  Info,
  Keyboard,
  Layers,
  LayoutGrid,
  ListChecks,
  Moon,
  PanelLeft,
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
import {
  closeLeaf,
  dwindleDirectionForRect,
  findLeaf,
  findLeafBy,
  findNeighborInDirection,
  listLeaves,
  makeLeaf,
  makeSplit,
  setSplitRatio,
  splitLeaf,
  swapWithSibling,
  toggleSplitOrientation,
  updateLeaf,
} from './tiling/bsp.js';
import HyprTilingCanvas from './components/HyprTilingCanvas.jsx';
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
  if (['fasta', 'protein_fasta', 'genbank'].includes(type)) return <Dna size={13} color="var(--accent)" />;
  if (['structure_pdb', 'structure_cif'].includes(type)) return <Box size={13} color="#0284c7" />;
  if (['sanger_ab1', 'sanger_scf'].includes(type)) return <Activity size={13} color="var(--blue)" />;
  if (type === 'msa') return <AlignLeft size={13} color="#0284c7" />;
  if (type === 'newick') return <GitBranch size={13} color="#15803d" />;
  if (type === 'deg_table') return <FileSpreadsheet size={13} color="#dc2626" />;
  if (type === 'html_report') return <FileCode2 size={13} color="#b45309" />;
  return <Layers size={13} color="var(--text-muted)" />;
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

function createBlankLayout() {
  const root = makeLeaf('welcome');
  return { tree: root, focusedId: root.id, zoomedId: null };
}

export default function App() {
  const [projects, setProjects] = useState([]);
  const [userPid, setUserPid] = useState(null);
  const [workspaceTab, setWorkspaceTab] = useState('workspace'); // workspace | demo
  const [tree, setTree] = useState({ folders: [], artifacts: [] });
  const [plugins, setPlugins] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [health, setHealth] = useState(null);

  // Per-project Hyprland BSP layout state: { [pid]: { tree, focusedId, zoomedId } }
  const [layoutsByPid, setLayoutsByPid] = useState({});
  // Per-artifact view & lineage cache so multiple artifact tiles render simultaneously
  const [artifactCache, setArtifactCache] = useState({});
  // Track last focused artifact ID so the Inspector tile always stays synced
  const [lastArtifactId, setLastArtifactId] = useState(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [collapsedFolders, setCollapsedFolders] = useState({});
  const [treeFilter, setTreeFilter] = useState('');
  const [theme, setTheme] = useState(() => localStorage.getItem('entropy_theme') || 'light');
  const [terminalEvents, setTerminalEvents] = useState([]);
  const [activeJobId, setActiveJobId] = useState(null);
  const [jobLogs, setJobLogs] = useState({});
  const [modalPlugin, setModalPlugin] = useState(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectDesc, setNewProjectDesc] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [keybindsOpen, setKeybindsOpen] = useState(false);
  const [toast, setToast] = useState(null);

  const termSeqRef = useRef(0);
  const fileInputRef = useRef(null);
  const unsubsRef = useRef({});
  const leafRefs = useRef({});
  const defaultLayoutRef = useRef(createBlankLayout());

  const demoProject = useMemo(() => projects.find(isDemoProject) || null, [projects]);
  const userProjects = useMemo(() => projects.filter((p) => !isDemoProject(p)), [projects]);
  const activePid = useMemo(() => {
    if (workspaceTab === 'demo') return demoProject?.id || null;
    return userPid || userProjects[0]?.id || demoProject?.id || null;
  }, [workspaceTab, demoProject, userPid, userProjects]);
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activePid) || null,
    [projects, activePid],
  );
  const isDemoMode = workspaceTab === 'demo';

  const currentLayout = (activePid && layoutsByPid[activePid]) || defaultLayoutRef.current;
  const tileTree = currentLayout.tree;
  const focusedId = currentLayout.focusedId;
  const zoomedId = currentLayout.zoomedId;

  const setLayoutForPid = useCallback((pid, updater) => {
    if (!pid) return;
    setLayoutsByPid((prev) => {
      const cur = prev[pid] || createBlankLayout();
      const next = typeof updater === 'function' ? updater(cur) : updater;
      return { ...prev, [pid]: next };
    });
  }, []);

  const setCurrentLayout = useCallback(
    (updater) => setLayoutForPid(activePid, updater),
    [activePid, setLayoutForPid],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('entropy_theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const notify = useCallback((msg, isError = false) => {
    setToast({ msg, isError });
    setTimeout(() => setToast((t) => (t?.msg === msg ? null : t)), 3600);
  }, []);

  const loadPlugins = useCallback(async () => {
    try {
      setPlugins(await api.listPlugins());
    } catch (err) {
      notify(err.message, true);
    }
  }, [notify]);

  const loadTree = useCallback(async (pid) => {
    if (!pid) return null;
    try {
      const data = await api.getTree(pid);
      setTree(data);
      return data;
    } catch (err) {
      notify(err.message, true);
      return null;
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

  const ensureArtifactLoaded = useCallback(
    async (pid, aid, force = false) => {
      if (!pid || !aid) return;
      let shouldFetch = true;
      setArtifactCache((prev) => {
        const existing = prev[aid];
        if (!force && existing && (existing.loading || existing.payload)) {
          shouldFetch = false;
          return prev;
        }
        return {
          ...prev,
          [aid]: { ...(existing || {}), loading: true, error: null },
        };
      });
      if (!shouldFetch) return;
      try {
        const [payload, lineage] = await Promise.all([
          api.viewArtifact(pid, aid),
          api.getLineage(pid, aid),
        ]);
        setArtifactCache((prev) => ({
          ...prev,
          [aid]: { loading: false, payload, lineage, error: null },
        }));
      } catch (err) {
        setArtifactCache((prev) => ({
          ...prev,
          [aid]: { loading: false, payload: null, lineage: null, error: err.message },
        }));
        notify(err.message, true);
      }
    },
    [notify],
  );

  // Initial app bootstrap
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

  // Load project tree & jobs whenever activePid changes, and initialize layout if needed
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
      setLayoutsByPid((prev) => {
        if (prev[activePid]) return prev;
        if (workspaceTab === 'demo' && t?.artifacts?.length) {
          const preferred = t.artifacts.find((a) => a.artifact_type === 'genbank') || t.artifacts[0];
          const mainPane = makeLeaf('artifact', { artifactId: preferred.id });
          const inspPane = makeLeaf('inspector');
          return {
            ...prev,
            [activePid]: {
              tree: makeSplit('row', 0.72, mainPane, inspPane),
              focusedId: mainPane.id,
              zoomedId: null,
            },
          };
        }
        return { ...prev, [activePid]: createBlankLayout() };
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [activePid]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-load view data for every open artifact tile in the current workspace
  const openLeaves = useMemo(() => listLeaves(tileTree), [tileTree]);
  useEffect(() => {
    if (!activePid) return;
    openLeaves.forEach((leaf) => {
      if (leaf.kind === 'artifact' && leaf.artifactId) {
        ensureArtifactLoaded(activePid, leaf.artifactId, false);
      }
    });
  }, [activePid, openLeaves, ensureArtifactLoaded]);

  // Keep lastArtifactId synced with the focused artifact tile
  const focusedLeaf = useMemo(() => findLeaf(tileTree, focusedId), [tileTree, focusedId]);
  useEffect(() => {
    if (focusedLeaf?.kind === 'artifact' && focusedLeaf.artifactId) {
      setLastArtifactId(focusedLeaf.artifactId);
    } else {
      const anyArt = openLeaves.find((l) => l.kind === 'artifact' && l.artifactId);
      if (anyArt && !openLeaves.some((l) => l.kind === 'artifact' && l.artifactId === lastArtifactId)) {
        setLastArtifactId(anyArt.artifactId);
      }
    }
  }, [focusedLeaf, openLeaves, lastArtifactId]);

  // Helper: pick Hyprland dwindle split direction from live DOM rect of target tile
  const getDwindleDir = useCallback((targetId) => {
    const el = leafRefs.current[targetId];
    return dwindleDirectionForRect(el ? el.getBoundingClientRect() : null);
  }, []);

  // Open an artifact in focused tile or in a new Hyprland dwindle split
  const openArtifact = useCallback(
    (aid, { inNewSplit = false, dir = null } = {}) => {
      if (!activePid || !aid) return;
      ensureArtifactLoaded(activePid, aid, false);
      setLastArtifactId(aid);
      setCurrentLayout((cur) => {
        const curFocused = findLeaf(cur.tree, cur.focusedId) || listLeaves(cur.tree)[0];
        if (inNewSplit && curFocused) {
          const splitDir = dir || getDwindleDir(curFocused.id);
          const nextLeaf = makeLeaf('artifact', { artifactId: aid });
          return {
            tree: splitLeaf(cur.tree, curFocused.id, splitDir, nextLeaf, 0.5),
            focusedId: nextLeaf.id,
            zoomedId: null,
          };
        }
        // Replace focused tile if it's welcome or an artifact tile
        if (curFocused && (curFocused.kind === 'welcome' || curFocused.kind === 'artifact')) {
          return {
            ...cur,
            tree: updateLeaf(cur.tree, curFocused.id, { kind: 'artifact', artifactId: aid }),
            focusedId: curFocused.id,
          };
        }
        // Otherwise reuse an existing welcome/artifact tile if present
        const reusable = findLeafBy(cur.tree, (l) => l.kind === 'welcome' || l.kind === 'artifact');
        if (reusable) {
          return {
            ...cur,
            tree: updateLeaf(cur.tree, reusable.id, { kind: 'artifact', artifactId: aid }),
            focusedId: reusable.id,
          };
        }
        // Otherwise dwindle-split a new artifact pane next to focused utility pane
        const target = curFocused || listLeaves(cur.tree)[0];
        const nextLeaf = makeLeaf('artifact', { artifactId: aid });
        return {
          tree: splitLeaf(cur.tree, target.id, dir || getDwindleDir(target.id), nextLeaf, 0.5),
          focusedId: nextLeaf.id,
          zoomedId: null,
        };
      });
    },
    [activePid, ensureArtifactLoaded, getDwindleDir, setCurrentLayout],
  );

  // Open or focus a tool pane (de_setup, public, plugins)
  const openOrFocusKind = useCallback(
    (kind, { toggle = false, preferredDir = null, ratio = 0.62 } = {}) => {
      setCurrentLayout((cur) => {
        const existing = findLeafBy(cur.tree, (l) => l.kind === kind);
        if (existing) {
          if (toggle) {
            const { tree: pruned, fallbackFocusId } = closeLeaf(cur.tree, existing.id);
            if (!pruned) return createBlankLayout();
            return {
              tree: pruned,
              focusedId: cur.focusedId === existing.id ? fallbackFocusId : cur.focusedId,
              zoomedId: cur.zoomedId === existing.id ? null : cur.zoomedId,
            };
          }
          return { ...cur, focusedId: existing.id, zoomedId: cur.zoomedId === existing.id ? cur.zoomedId : null };
        }
        const leaves = listLeaves(cur.tree);
        if (leaves.length === 1 && leaves[0].kind === 'welcome' && !toggle) {
          return {
            tree: updateLeaf(cur.tree, leaves[0].id, { kind, artifactId: undefined }),
            focusedId: leaves[0].id,
            zoomedId: null,
          };
        }
        const target = findLeaf(cur.tree, cur.focusedId) || leaves[0];
        const dir = leaves.length > 1 ? getDwindleDir(target.id) : (preferredDir || getDwindleDir(target.id));
        const newPane = makeLeaf(kind);
        return {
          tree: splitLeaf(cur.tree, target.id, dir, newPane, leaves.length > 1 ? 0.5 : ratio),
          focusedId: newPane.id,
          zoomedId: null,
        };
      });
    },
    [getDwindleDir, setCurrentLayout],
  );

  const handleSplitPane = useCallback(
    (paneId, dir) => {
      setCurrentLayout((cur) => {
        const newPane = makeLeaf('welcome');
        return {
          tree: splitLeaf(cur.tree, paneId, dir, newPane, 0.5),
          focusedId: newPane.id,
          zoomedId: null,
        };
      });
    },
    [setCurrentLayout],
  );

  const handleClosePane = useCallback(
    (paneId) => {
      setCurrentLayout((cur) => {
        const { tree: pruned, fallbackFocusId } = closeLeaf(cur.tree, paneId);
        if (!pruned) return createBlankLayout();
        return {
          tree: pruned,
          focusedId: cur.focusedId === paneId ? fallbackFocusId : cur.focusedId,
          zoomedId: cur.zoomedId === paneId ? null : cur.zoomedId,
        };
      });
    },
    [setCurrentLayout],
  );

  const handleSwapPane = useCallback(
    (paneId) => {
      setCurrentLayout((cur) => ({
        ...cur,
        tree: swapWithSibling(cur.tree, paneId),
      }));
    },
    [setCurrentLayout],
  );

  const handleToggleOrientation = useCallback(
    (paneId) => {
      setCurrentLayout((cur) => ({
        ...cur,
        tree: toggleSplitOrientation(cur.tree, paneId),
      }));
    },
    [setCurrentLayout],
  );

  const handleZoomPane = useCallback(
    (paneId) => {
      setCurrentLayout((cur) => ({
        ...cur,
        focusedId: paneId,
        zoomedId: cur.zoomedId === paneId ? null : paneId,
      }));
    },
    [setCurrentLayout],
  );

  const handleResizeSplit = useCallback(
    (splitId, ratio) => {
      setCurrentLayout((cur) => ({
        ...cur,
        tree: setSplitRatio(cur.tree, splitId, ratio),
      }));
    },
    [setCurrentLayout],
  );

  const applyPreset = useCallback(
    (preset) => {
      const arts = tree.artifacts || [];
      const primaryArtId =
        (focusedLeaf?.kind === 'artifact' && focusedLeaf.artifactId) ||
        lastArtifactId ||
        arts[0]?.id ||
        null;
      const secondArtId = arts.find((a) => a.id !== primaryArtId)?.id || null;

      if (preset === 'single') {
        const main = primaryArtId ? makeLeaf('artifact', { artifactId: primaryArtId }) : makeLeaf('welcome');
        setCurrentLayout({ tree: main, focusedId: main.id, zoomedId: null });
        return;
      }
      if (preset === 'dual') {
        const left = primaryArtId ? makeLeaf('artifact', { artifactId: primaryArtId }) : makeLeaf('welcome');
        const right = secondArtId ? makeLeaf('artifact', { artifactId: secondArtId }) : makeLeaf('welcome');
        setCurrentLayout({ tree: makeSplit('row', 0.5, left, right), focusedId: left.id, zoomedId: null });
        return;
      }
      if (preset === 'workbench') {
        const left = primaryArtId ? makeLeaf('artifact', { artifactId: primaryArtId }) : makeLeaf('welcome');
        const rightTop = makeLeaf('inspector');
        const rightBot = makeLeaf('terminal');
        setCurrentLayout({
          tree: makeSplit('row', 0.7, left, makeSplit('col', 0.55, rightTop, rightBot)),
          focusedId: left.id,
          zoomedId: null,
        });
        return;
      }
      if (preset === 'analysis') {
        const top = primaryArtId ? makeLeaf('artifact', { artifactId: primaryArtId }) : makeLeaf('welcome');
        const botLeft = makeLeaf('terminal');
        const botRight = makeLeaf('jobs');
        setCurrentLayout({
          tree: makeSplit('col', 0.66, top, makeSplit('row', 0.52, botLeft, botRight)),
          focusedId: top.id,
          zoomedId: null,
        });
      }
    },
    [tree.artifacts, focusedLeaf, lastArtifactId, setCurrentLayout],
  );

  // Hyprland-style keyboard shortcuts (Alt + key, ignored while typing in inputs)
  useEffect(() => {
    const onKeyDown = (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const tag = (e.target?.tagName || '').toUpperCase();
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || e.target?.isContentEditable) return;

      const key = e.key.toLowerCase();
      if (key === 'v') {
        e.preventDefault();
        if (focusedId) handleSplitPane(focusedId, 'row');
      } else if (key === 'h') {
        e.preventDefault();
        if (focusedId) handleSplitPane(focusedId, 'col');
      } else if (key === 'e') {
        e.preventDefault();
        if (focusedId) handleToggleOrientation(focusedId);
      } else if (key === 's') {
        e.preventDefault();
        if (focusedId) handleSwapPane(focusedId);
      } else if (key === 'z') {
        e.preventDefault();
        if (focusedId) handleZoomPane(focusedId);
      } else if (key === 'q') {
        e.preventDefault();
        if (focusedId) handleClosePane(focusedId);
      } else if (key === 'b') {
        e.preventDefault();
        setSidebarOpen((o) => !o);
      } else if (key === 't') {
        e.preventDefault();
        openOrFocusKind('terminal', { toggle: true, preferredDir: 'row', ratio: 0.68 });
      } else if (key === 'i') {
        e.preventDefault();
        openOrFocusKind('inspector', { toggle: true, preferredDir: 'row', ratio: 0.72 });
      } else if (key === 'j') {
        e.preventDefault();
        openOrFocusKind('jobs', { toggle: true, preferredDir: 'col', ratio: 0.72 });
      } else if (key === '/') {
        e.preventDefault();
        setKeybindsOpen((o) => !o);
      } else if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
        e.preventDefault();
        const dirMap = { arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down' };
        const rects = {};
        Object.entries(leafRefs.current).forEach(([id, el]) => {
          if (el) rects[id] = el.getBoundingClientRect();
        });
        const nextId = findNeighborInDirection(rects, focusedId, dirMap[key]);
        if (nextId) {
          setCurrentLayout((cur) => ({ ...cur, focusedId: nextId, zoomedId: null }));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    focusedId,
    handleSplitPane,
    handleToggleOrientation,
    handleSwapPane,
    handleZoomPane,
    handleClosePane,
    openOrFocusKind,
    setCurrentLayout,
  ]);

  const handleCreateProject = async (e) => {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (!trimmed) return;
    setCreatingProject(true);
    try {
      const created = await api.createProject(trimmed, newProjectDesc.trim());
      setProjects((prev) => [created, ...prev]);
      setUserPid(created.id);
      setWorkspaceTab('workspace');
      setLayoutsByPid((prev) => ({ ...prev, [created.id]: createBlankLayout() }));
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
      openArtifact(art.id);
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
      // Close any tiles displaying the deleted artifact
      setCurrentLayout((cur) => {
        let nextTree = cur.tree;
        let nextFocus = cur.focusedId;
        let nextZoom = cur.zoomedId;
        listLeaves(cur.tree)
          .filter((l) => l.kind === 'artifact' && l.artifactId === aid)
          .forEach((l) => {
            const res = closeLeaf(nextTree, l.id);
            nextTree = res.tree;
            if (nextFocus === l.id) nextFocus = res.fallbackFocusId;
            if (nextZoom === l.id) nextZoom = null;
          });
        if (!nextTree) return createBlankLayout();
        return { tree: nextTree, focusedId: nextFocus, zoomedId: nextZoom };
      });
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
      setActiveJobId(job.id);
      setJobLogs((prev) => ({ ...prev, [job.id]: `[queued] ${pluginId}...\n` }));
      // Ensure live terminal tile is open when a plugin runs
      openOrFocusKind('terminal', { toggle: false, preferredDir: 'col', ratio: 0.68 });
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
    const arts = (tree.artifacts || []).filter(
      (a) => !q || a.name.toLowerCase().includes(q) || a.artifact_type.toLowerCase().includes(q),
    );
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

  const openArtifactIds = useMemo(
    () => new Set(openLeaves.filter((l) => l.kind === 'artifact' && l.artifactId).map((l) => l.artifactId)),
    [openLeaves],
  );

  const inspectedArtifact = useMemo(() => {
    const targetAid =
      (focusedLeaf?.kind === 'artifact' && focusedLeaf.artifactId) || lastArtifactId || null;
    return (tree.artifacts || []).find((a) => a.id === targetAid) || null;
  }, [focusedLeaf, lastArtifactId, tree.artifacts]);

  const compatiblePlugins = useMemo(() => {
    if (!inspectedArtifact) return [];
    return plugins.filter((p) =>
      (p.manifest.inputs || []).some((inp) => inp.artifact_types.includes(inspectedArtifact.artifact_type)),
    );
  }, [plugins, inspectedArtifact]);

  const activeJob = jobs.find((j) => j.id === activeJobId) || jobs[0] || null;
  const hasTerminal = openLeaves.some((l) => l.kind === 'terminal');
  const hasInspector = openLeaves.some((l) => l.kind === 'inspector');
  const hasJobs = openLeaves.some((l) => l.kind === 'jobs');
  const hasDeSetup = openLeaves.some((l) => l.kind === 'de_setup');
  const hasPublic = openLeaves.some((l) => l.kind === 'public');
  const hasPlugins = openLeaves.some((l) => l.kind === 'plugins');

  const renderTileMeta = useCallback(
    (leaf) => {
      if (leaf.kind === 'artifact') {
        const art = (tree.artifacts || []).find((a) => a.id === leaf.artifactId);
        return {
          title: art?.name || 'Artifact',
          icon: artifactIcon(art?.artifact_type),
          badge: art?.artifact_type || null,
          noPadding: art?.viewer_hint === 'html_report',
          extraActions: art ? (
            <button
              className="hypr-btn hypr-btn-close"
              title="Delete artifact from project"
              aria-label="Delete artifact"
              onClick={(e) => {
                e.stopPropagation();
                handleDeleteArtifact(art.id, art.name);
              }}
            >
              <Trash2 size={11} />
            </button>
          ) : null,
        };
      }
      if (leaf.kind === 'inspector') {
        return {
          title: inspectedArtifact ? `Inspector · ${inspectedArtifact.name}` : 'Inspector',
          icon: <Info size={12} color="var(--accent)" />,
          badge: 'Meta',
        };
      }
      if (leaf.kind === 'terminal') {
        return {
          title: 'Plugin Terminal',
          icon: <Terminal size={12} color="#2dd4bf" />,
          badge: activeJob?.status || null,
          badgeClass: activeJob ? statusBadgeClass(activeJob.status) : 'badge-neutral',
          darkSurface: true,
          noPadding: true,
        };
      }
      if (leaf.kind === 'jobs') {
        return {
          title: 'Jobs & Live Logs',
          icon: <ListChecks size={12} color="var(--blue)" />,
          badge: `${jobs.length}`,
          noPadding: true,
        };
      }
      if (leaf.kind === 'de_setup') {
        return {
          title: 'DE Setup',
          icon: <FlaskConical size={12} color="var(--accent)" />,
          badge: 'RNA-seq',
        };
      }
      if (leaf.kind === 'public') {
        return {
          title: 'Public Data',
          icon: <Globe size={12} color="var(--blue)" />,
          badge: 'Search & Pull',
        };
      }
      if (leaf.kind === 'plugins') {
        return {
          title: `Plugins (${plugins.length})`,
          icon: <Puzzle size={12} color="var(--accent)" />,
          badge: 'FOSS',
        };
      }
      return {
        title: activeProject?.name || 'Workspace',
        icon: <Dna size={12} color="var(--accent)" />,
        badge: isDemoMode ? 'Demo' : 'Blank',
        badgeClass: isDemoMode ? 'badge-teal' : 'badge-neutral',
      };
    },
    [tree.artifacts, inspectedArtifact, activeJob, jobs.length, plugins.length, activeProject, isDemoMode], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const renderTileBody = useCallback(
    (leaf) => {
      if (leaf.kind === 'de_setup') {
        return (
          <ContrastBuilder
            projectId={activePid}
            artifacts={tree.artifacts || []}
            notify={notify}
            onSavedArtifact={async () => {
              await loadTree(activePid);
            }}
            onLaunchDE={(pluginId, inputs, params) => {
              handleSubmitJob(pluginId, inputs, params);
            }}
          />
        );
      }

      if (leaf.kind === 'public') {
        return (
          <PublicDataBrowser
            projectId={activePid}
            notify={notify}
            onFetched={async (art) => {
              await loadTree(activePid);
              openArtifact(art.id, { inNewSplit: openLeaves.length === 1 });
            }}
          />
        );
      }

      if (leaf.kind === 'plugins') {
        return (
          <PluginCatalog
            plugins={plugins}
            onRefresh={loadPlugins}
            onRunPlugin={openPluginModal}
            notify={notify}
          />
        );
      }

      if (leaf.kind === 'terminal') {
        return (
          <TerminalSideView
            tiled
            jobs={jobs}
            activeJobId={activeJob?.id || null}
            onSelectJob={(jid) => setActiveJobId(jid)}
            liveEvents={terminalEvents}
            onClearLive={() => setTerminalEvents([])}
            onCancelJob={async (jid) => {
              await api.cancelJob(jid);
              loadJobs(activePid);
            }}
            onClose={() => handleClosePane(leaf.id)}
          />
        );
      }

      if (leaf.kind === 'jobs') {
        return (
          <div className="jobs-body" style={{ height: '100%' }}>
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
        );
      }

      if (leaf.kind === 'inspector') {
        const lin = inspectedArtifact ? artifactCache[inspectedArtifact.id]?.lineage || null : null;
        return !inspectedArtifact ? (
          <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: 6 }}>
            Focus or open an artifact tile to inspect its metadata, compatible plugins, and provenance lineage.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <section>
              <div className="panel-title" style={{ marginBottom: 8 }}>Metadata</div>
              <div className="kv-list">
                <span className="kv-k">Name</span>
                <span className="kv-v">{inspectedArtifact.name}</span>
                <span className="kv-k">Type</span>
                <span className="kv-v">{inspectedArtifact.artifact_type}</span>
                <span className="kv-k">Tech</span>
                <span className="kv-v">{inspectedArtifact.seq_tech}</span>
                <span className="kv-k">Storage</span>
                <span className="kv-v">{inspectedArtifact.storage_mode}</span>
                <span className="kv-k">Size</span>
                <span className="kv-v">{inspectedArtifact.size_bytes.toLocaleString()} B</span>
                {inspectedArtifact.sha256 && (
                  <>
                    <span className="kv-k">SHA-256</span>
                    <span className="kv-v">{inspectedArtifact.sha256.slice(0, 14)}…</span>
                  </>
                )}
                {inspectedArtifact.metadata?.source_db && (
                  <>
                    <span className="kv-k">Source DB</span>
                    <span className="kv-v">{inspectedArtifact.metadata.source_db}</span>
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
                    const firstInp = p.manifest.inputs.find((i) =>
                      i.artifact_types.includes(inspectedArtifact.artifact_type),
                    );
                    return (
                      <button
                        key={p.manifest.id}
                        className="btn btn-sm"
                        style={{ justifyContent: 'space-between' }}
                        onClick={() =>
                          openPluginModal(
                            p.manifest.id,
                            firstInp ? { [firstInp.name]: [inspectedArtifact.id] } : {},
                          )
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
              <ProvenanceDag
                lineage={lin}
                onSelectArtifact={(aid) => openArtifact(aid, { inNewSplit: true })}
              />
            </section>
          </div>
        );
      }

      if (leaf.kind === 'artifact' && leaf.artifactId) {
        const entry = artifactCache[leaf.artifactId];
        if (!entry || entry.loading) {
          return <div className="wb-card"><div className="empty-state">Loading artifact...</div></div>;
        }
        const vp = entry.payload;
        if (!vp) {
          return (
            <div className="wb-card">
              <div className="empty-state">{entry.error || 'Artifact unavailable.'}</div>
            </div>
          );
        }
        if (vp.kind === 'sequence') {
          return (
            <SequenceViewer
              projectId={activePid}
              artifact={vp.artifact}
              data={vp.data}
              editCount={vp.edit_count}
              onRefresh={() => ensureArtifactLoaded(activePid, vp.artifact.id, true)}
              onRunPlugin={openPluginModal}
              notify={notify}
            />
          );
        }
        if (vp.kind === 'sanger_trace') return <SangerViewer artifact={vp.artifact} data={vp.data} />;
        if (vp.kind === 'msa') return <MsaViewer artifact={vp.artifact} data={vp.data} onRunPlugin={openPluginModal} />;
        if (vp.kind === 'phylotree') return <TreeViewer artifact={vp.artifact} data={vp.data} />;
        if (vp.kind === 'de_dashboard') return <DeDashboard artifact={vp.artifact} data={vp.data} />;
        if (vp.kind === 'structure_3d') {
          return (
            <Structure3DViewer
              artifact={vp.artifact}
              data={vp.data}
              theme={theme}
              onRunPlugin={openPluginModal}
            />
          );
        }
        if (vp.kind === 'igv') {
          return <IgvAlignmentViewer artifact={vp.artifact} data={vp.data} onRunPlugin={openPluginModal} />;
        }
        if (vp.kind === 'html_report') {
          return <HtmlReportViewer artifact={vp.artifact} data={vp.data} />;
        }
        if (vp.kind === 'table' && vp.artifact.artifact_type === 'vcf') {
          return <VariantTrackViewer artifact={vp.artifact} data={vp.data} onRunPlugin={openPluginModal} />;
        }
        if (vp.kind === 'table') return <TableViewer artifact={vp.artifact} data={vp.data} />;
        return (
          <div className="wb-card">
            <h2 className="wb-card-title">{vp.artifact.name}</h2>
            <p className="wb-card-sub">
              Raw artifact ({(vp.data.size_bytes || 0).toLocaleString()} bytes). Open the Inspector tile (<code>Alt+I</code>) to run a compatible plugin.
            </p>
          </div>
        );
      }

      // Blank / New Split Tile launcher
      const arts = tree.artifacts || [];
      return (
        <div className="wb-card" style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="empty-state" style={{ padding: '28px 20px', gap: 12 }}>
            <Dna size={30} strokeWidth={1.5} color="var(--accent)" />
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              {openLeaves.length > 1 ? 'Open in This Tile' : activeProject?.name || 'Workspace'}
            </div>
            <div style={{ maxWidth: 420, textAlign: 'center', lineHeight: 1.5, fontSize: 12.5 }}>
              {arts.length === 0
                ? activeProject?.description ||
                  'Blank tiling workspace. Import files, pull from Public Data, or use Alt+V / Alt+H to split tiles.'
                : 'Click any file in the left sidebar (Shift+Click to open in a new split), or launch a pane below.'}
            </div>
            <div className="hypr-quick-list">
              <button className="btn btn-sm btn-primary" onClick={() => fileInputRef.current?.click()}>
                <Upload size={12} /> Import File
              </button>
              <button
                className="btn btn-sm"
                onClick={() =>
                  setCurrentLayout((cur) => ({
                    ...cur,
                    tree: updateLeaf(cur.tree, leaf.id, { kind: 'public', artifactId: undefined }),
                  }))
                }
              >
                <Globe size={12} /> Public Data
              </button>
              <button
                className="btn btn-sm"
                onClick={() =>
                  setCurrentLayout((cur) => ({
                    ...cur,
                    tree: updateLeaf(cur.tree, leaf.id, { kind: 'inspector', artifactId: undefined }),
                  }))
                }
              >
                <Info size={12} /> Inspector
              </button>
              <button
                className="btn btn-sm"
                onClick={() =>
                  setCurrentLayout((cur) => ({
                    ...cur,
                    tree: updateLeaf(cur.tree, leaf.id, { kind: 'terminal', artifactId: undefined }),
                  }))
                }
              >
                <Terminal size={12} /> Terminal
              </button>
              <button className="btn btn-sm" onClick={() => setNewProjectOpen(true)}>
                <Plus size={12} /> New Project
              </button>
              {demoProject && !isDemoMode && (
                <button className="btn btn-sm" onClick={() => setWorkspaceTab('demo')}>
                  <BookOpen size={12} /> Explore Demo
                </button>
              )}
            </div>
            {arts.length > 0 && (
              <div className="hypr-quick-list" style={{ marginTop: 4 }}>
                {arts.slice(0, 6).map((a) => (
                  <button
                    key={a.id}
                    className="btn btn-sm"
                    style={{ fontSize: 11.5 }}
                    onClick={() =>
                      setCurrentLayout((cur) => {
                        ensureArtifactLoaded(activePid, a.id, false);
                        setLastArtifactId(a.id);
                        return {
                          ...cur,
                          tree: updateLeaf(cur.tree, leaf.id, { kind: 'artifact', artifactId: a.id }),
                          focusedId: leaf.id,
                        };
                      })
                    }
                  >
                    {artifactIcon(a.artifact_type)} {a.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    },
    [
      activePid,
      tree.artifacts,
      notify,
      loadTree,
      openArtifact,
      openLeaves.length,
      plugins,
      loadPlugins,
      jobs,
      activeJob,
      terminalEvents,
      loadJobs,
      handleClosePane,
      jobLogs,
      inspectedArtifact,
      artifactCache,
      compatiblePlugins,
      ensureArtifactLoaded,
      theme,
      activeProject,
      setCurrentLayout,
      demoProject,
      isDemoMode,
    ], // eslint-disable-line react-hooks/exhaustive-deps
  );

  return (
    <div className="wb-shell-tiled">
      {/* Top Bar */}
      <header className="wb-topbar">
        <div className="wb-brand">
          <button
            className={`btn-icon ${sidebarOpen ? '' : 'active'}`}
            onClick={() => setSidebarOpen((o) => !o)}
            title="Toggle Project Files rail (Alt+B)"
            aria-label="Toggle sidebar"
          >
            <PanelLeft size={15} />
          </button>
          <div className="wb-logo"><Dna size={16} /></div>
          <div>
            <h1>Entropy</h1>
            <div className="wb-brand-sub">Hypr-Tiled · v{health?.version || '0.1.0'}</div>
          </div>
        </div>

        <nav className="wb-nav-pills">
          <button
            className={`wb-nav-pill ${workspaceTab === 'workspace' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('workspace')}
          >
            <Database size={13} /> Workspace
          </button>
          <button
            className={`wb-nav-pill ${hasDeSetup ? 'active' : ''}`}
            onClick={() => openOrFocusKind('de_setup', { toggle: false, preferredDir: 'row', ratio: 0.52 })}
            title="Open or focus DE Setup tile"
          >
            <FlaskConical size={13} /> DE Setup
          </button>
          <button
            className={`wb-nav-pill ${hasPublic ? 'active' : ''}`}
            onClick={() => openOrFocusKind('public', { toggle: false, preferredDir: 'row', ratio: 0.52 })}
            title="Open or focus Public Data tile"
          >
            <Globe size={13} /> Public Data
          </button>
          <button
            className={`wb-nav-pill ${hasPlugins ? 'active' : ''}`}
            onClick={() => openOrFocusKind('plugins', { toggle: false, preferredDir: 'row', ratio: 0.52 })}
            title="Open or focus Plugins catalog tile"
          >
            <Puzzle size={13} /> Plugins ({plugins.length})
          </button>
          {demoProject && (
            <button
              className={`wb-nav-pill ${workspaceTab === 'demo' ? 'active' : ''}`}
              onClick={() => setWorkspaceTab('demo')}
              title="Browse the built-in Demo Lab Project"
            >
              <BookOpen size={13} /> Demo
            </button>
          )}
        </nav>

        <div className="wb-topbar-actions">
          <div className="wb-project-group">
            <select
              className="select"
              style={{ width: 124 }}
              aria-label="Active workspace project"
              value={userPid || userProjects[0]?.id || ''}
              onChange={(e) => {
                setUserPid(e.target.value);
                if (workspaceTab === 'demo') setWorkspaceTab('workspace');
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
              style={{ padding: '4px 7px' }}
            >
              <Plus size={13} />
            </button>
            {!isDemoMode && userProjects.length > 1 && activeProject && !isDemoProject(activeProject) && (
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

          <select
            className="select"
            style={{ width: 102 }}
            aria-label="Tiling layout preset"
            value=""
            onChange={(e) => {
              if (e.target.value) applyPreset(e.target.value);
            }}
            title="Apply Hyprland tiling preset"
          >
            <option value="">Tiles ({openLeaves.length})…</option>
            <option value="single">Single Tile</option>
            <option value="dual">Dual Split (50/50)</option>
            <option value="workbench">Workbench (Insp+Term)</option>
            <option value="analysis">Analysis (Term+Jobs)</option>
          </select>

          <button
            className={`btn btn-sm ${hasInspector ? 'btn-term-active' : ''}`}
            onClick={() => openOrFocusKind('inspector', { toggle: true, preferredDir: 'row', ratio: 0.72 })}
            title="Toggle Inspector tile (Alt+I)"
            aria-label="Toggle Inspector tile"
          >
            <Info size={13} />
          </button>
          <button
            className={`btn btn-sm ${hasJobs ? 'btn-term-active' : ''}`}
            onClick={() => openOrFocusKind('jobs', { toggle: true, preferredDir: 'col', ratio: 0.72 })}
            title="Toggle Jobs tile (Alt+J)"
            aria-label="Toggle Jobs tile"
          >
            <ListChecks size={13} />
          </button>
          <button
            className={`btn btn-sm ${hasTerminal ? 'btn-term-active' : ''}`}
            onClick={() => openOrFocusKind('terminal', { toggle: true, preferredDir: 'row', ratio: 0.68 })}
            title="Toggle Plugin Terminal tile (Alt+T)"
          >
            <Terminal size={13} />
          </button>
          <button
            className="btn btn-sm"
            onClick={() => setKeybindsOpen(true)}
            title="Hyprland tiling keybinds (Alt+/)"
            aria-label="Show tiling keybinds"
          >
            <Keyboard size={13} />
          </button>
          <button
            className="btn btn-sm"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Toggle color theme"
          >
            {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>
          <input ref={fileInputRef} type="file" hidden onChange={handleImport} />
          <button className="btn btn-sm btn-primary" onClick={() => fileInputRef.current?.click()}>
            <Upload size={13} /> Import
          </button>
        </div>
      </header>

      {/* Main Body: Collapsible Project Files Rail + Hyprland BSP Tiling Canvas */}
      <div className="wb-hypr-body">
        {sidebarOpen && (
          <aside className="wb-sidebar">
            <div className="panel-head">
              <div className="inline-row" style={{ gap: 6, minWidth: 0 }}>
                <span className="panel-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {isDemoMode ? 'Demo Files' : activeProject?.name || 'Project Files'}
                </span>
                {isDemoMode && <span className="badge badge-teal">Demo</span>}
              </div>
              <div className="inline-row" style={{ gap: 4 }}>
                {!isDemoMode && activePid && (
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

            {newFolderOpen && !isDemoMode && (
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
                placeholder="Filter files (Shift+Click to tile)..."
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
                          className={`tree-item ${openArtifactIds.has(a.id) ? 'active' : ''}`}
                          onClick={(e) => openArtifact(a.id, { inNewSplit: e.shiftKey })}
                        >
                          {artifactIcon(a.artifact_type)}
                          <span className="tree-item-name" title={`${a.name} (Shift+Click to open in new tile)`}>
                            {a.name}
                          </span>
                          <button
                            className="tree-split-btn"
                            title="Open in new tiled pane"
                            aria-label={`Open ${a.name} in new tile`}
                            onClick={(e) => {
                              e.stopPropagation();
                              openArtifact(a.id, { inNewSplit: true });
                            }}
                          >
                            <Columns2 size={11} />
                          </button>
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
                      className={`tree-item ${openArtifactIds.has(a.id) ? 'active' : ''}`}
                      onClick={(e) => openArtifact(a.id, { inNewSplit: e.shiftKey })}
                    >
                      {artifactIcon(a.artifact_type)}
                      <span className="tree-item-name" title={`${a.name} (Shift+Click to open in new tile)`}>
                        {a.name}
                      </span>
                      <button
                        className="tree-split-btn"
                        title="Open in new tiled pane"
                        aria-label={`Open ${a.name} in new tile`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openArtifact(a.id, { inNewSplit: true });
                        }}
                      >
                        <Columns2 size={11} />
                      </button>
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
        )}

        <HyprTilingCanvas
          tree={tileTree}
          focusedId={focusedId}
          zoomedId={zoomedId}
          leafRefs={leafRefs}
          onFocus={(id) => setCurrentLayout((cur) => ({ ...cur, focusedId: id }))}
          onResize={handleResizeSplit}
          onSplit={handleSplitPane}
          onToggleOrientation={handleToggleOrientation}
          onSwap={handleSwapPane}
          onZoom={handleZoomPane}
          onClose={handleClosePane}
          renderMeta={renderTileMeta}
          renderBody={renderTileBody}
        />
      </div>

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
                  Starts a blank workspace with its own file tree, tiling layout, provenance DAG, and jobs.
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

      {keybindsOpen && (
        <div className="modal-backdrop" onClick={() => setKeybindsOpen(false)}>
          <div className="modal-box" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="inline-row" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
              <div className="inline-row" style={{ gap: 8 }}>
                <LayoutGrid size={16} color="var(--accent)" />
                <h3 style={{ margin: 0, fontSize: 15 }}>Hyprland Tiling Keybinds</h3>
              </div>
              <button className="btn-icon" onClick={() => setKeybindsOpen(false)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <div className="kbd-grid">
              <span className="kbd-chip">Alt + V</span><span>Split focused tile right (vertical divider)</span>
              <span className="kbd-chip">Alt + H</span><span>Split focused tile down (horizontal divider)</span>
              <span className="kbd-chip">Alt + E</span><span>Toggle split orientation (row ↔ col)</span>
              <span className="kbd-chip">Alt + S</span><span>Swap focused tile with neighbor</span>
              <span className="kbd-chip">Alt + Z</span><span>Zoom / restore focused tile (monocle)</span>
              <span className="kbd-chip">Alt + Q</span><span>Close focused tile</span>
              <span className="kbd-chip">Alt + Arrows</span><span>Move focus left / right / up / down</span>
              <span className="kbd-chip">Shift + Click</span><span>Open file from sidebar in a new dwindle tile</span>
              <span className="kbd-chip">Alt + I / T / J</span><span>Toggle Inspector / Terminal / Jobs tile</span>
              <span className="kbd-chip">Alt + B</span><span>Toggle left Project Files rail</span>
              <span className="kbd-chip">Alt + /</span><span>Toggle this keybinds cheatsheet</span>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast ${toast.isError ? 'error' : ''}`}>{toast.msg}</div>}
    </div>
  );
}
