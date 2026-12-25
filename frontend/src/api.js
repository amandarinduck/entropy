/* Entropy API & SSE client (uses HttpOnly session cookie or optional dev token) */

const getToken = () => window.__ENTROPY_TOKEN__ || sessionStorage.getItem('entropy_token') || '';

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers['X-Entropy-Token'] = token;
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(path, { credentials: 'same-origin', ...options, headers });
  if (!resp.ok) {
    let msg = `${resp.status} ${resp.statusText}`;
    try {
      const data = await resp.json();
      if (data?.detail) msg = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const ct = resp.headers.get('content-type') || '';
  if (ct.includes('application/json')) return resp.json();
  return resp.text();
}

export const api = {
  health: () => request('/api/v1/health'),
  listProjects: () => request('/api/v1/projects'),
  createProject: (name, description = '') =>
    request('/api/v1/projects', { method: 'POST', body: JSON.stringify({ name, description }) }),
  deleteProject: (pid) => request(`/api/v1/projects/${pid}`, { method: 'DELETE' }),
  getTree: (pid) => request(`/api/v1/projects/${pid}/tree`),
  createFolder: (pid, name) =>
    request(`/api/v1/projects/${pid}/folders`, { method: 'POST', body: JSON.stringify({ name }) }),
  importFile: (pid, file, folderId, seqTech) => {
    const fd = new FormData();
    fd.append('file', file);
    if (folderId) fd.append('folder_id', folderId);
    if (seqTech) fd.append('seq_tech', seqTech);
    return request(`/api/v1/projects/${pid}/artifacts/import`, { method: 'POST', body: fd });
  },
  createTextArtifact: (pid, payload) =>
    request(`/api/v1/projects/${pid}/artifacts/text`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteArtifact: (pid, aid) =>
    request(`/api/v1/projects/${pid}/artifacts/${aid}`, { method: 'DELETE' }),
  viewArtifact: (pid, aid) => request(`/api/v1/projects/${pid}/artifacts/${aid}/view`),
  getLineage: (pid, aid) => request(`/api/v1/projects/${pid}/artifacts/${aid}/lineage`),
  addAnnotation: (pid, aid, opType, featurePatch) =>
    request(`/api/v1/projects/${pid}/artifacts/${aid}/annotations`, {
      method: 'POST',
      body: JSON.stringify({ op_type: opType, feature_patch: featurePatch }),
    }),
  exportUrl: (pid, aid, fmt) => `/api/v1/projects/${pid}/artifacts/${aid}/export?fmt=${fmt}`,
  listPlugins: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/api/v1/plugins${qs ? `?${qs}` : ''}`);
  },
  refreshPlugins: () => request('/api/v1/plugins/refresh', { method: 'POST' }),
  setupPluginEnv: (pluginId) => request(`/api/v1/plugins/${pluginId}/env/setup`, { method: 'POST' }),
  listJobs: (pid) => request(`/api/v1/jobs${pid ? `?project_id=${pid}` : ''}`),
  getJobLogs: (jid) => request(`/api/v1/jobs/${jid}/logs`),
  submitJob: (pid, pluginId, inputs, params) =>
    request(`/api/v1/projects/${pid}/jobs`, {
      method: 'POST',
      body: JSON.stringify({ plugin_id: pluginId, inputs, params }),
    }),
  cancelJob: (jid) => request(`/api/v1/jobs/${jid}/cancel`, { method: 'POST' }),
  launchViewer: (pluginId, artifactIds) =>
    request('/api/v1/viewers/launch', {
      method: 'POST',
      body: JSON.stringify({ plugin_id: pluginId, artifact_ids: artifactIds }),
    }),
  searchPublic: (source, q, limit = 15) =>
    request(`/api/v1/public/search?source=${encodeURIComponent(source)}&q=${encodeURIComponent(q)}&limit=${limit}`),
  fetchPublic: (projectId, source, accession, fmt = 'fasta') =>
    request('/api/v1/public/fetch', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, source, accession, fmt }),
    }),
  subscribeJob: (jid, onEvent) => {
    const token = getToken();
    const url = `/api/v1/jobs/${jid}/events${token ? `?token=${encodeURIComponent(token)}` : ''}`;
    const es = new EventSource(url, { withCredentials: true });
    es.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(ev.data));
      } catch {
        /* ignore */
      }
    };
    es.onerror = () => es.close();
    return () => es.close();
  },
};
