import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  StopCircle,
  Terminal,
  Trash2,
  WrapText,
  X,
} from 'lucide-react';
import { api } from '../api.js';

function statusColor(status) {
  if (status === 'succeeded') return '#4ade80';
  if (status === 'failed') return '#f87171';
  if (status === 'cancelled') return '#fbbf24';
  if (['running', 'resolving_env', 'parsing_outputs'].includes(status)) return '#38bdf8';
  return '#94a3b8';
}

export default function TerminalSideView({
  jobs,
  activeJobId,
  onSelectJob,
  liveEvents,
  onClearLive,
  onCancelJob,
  onClose,
  tiled = false,
}) {
  const [scope, setScope] = useState('selected'); // selected | all
  const [wrap, setWrap] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [savedLog, setSavedLog] = useState(null);
  const bodyRef = useRef(null);

  const activeJob = useMemo(
    () => jobs.find((j) => j.id === activeJobId) || jobs[0] || null,
    [jobs, activeJobId],
  );

  // Pull persisted stdout/stderr & exact argv when viewing an existing job
  useEffect(() => {
    let cancelled = false;
    if (!activeJob?.id) {
      setSavedLog(null);
      return undefined;
    }
    api
      .getJobLogs(activeJob.id)
      .then((res) => {
        if (!cancelled) setSavedLog(res);
      })
      .catch(() => {
        if (!cancelled) setSavedLog(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeJob?.id, activeJob?.status]);

  const currentCommand = useMemo(() => {
    if (!activeJob) return '';
    return activeJob.command_str || savedLog?.command_str || (activeJob.argv || []).join(' ');
  }, [activeJob, savedLog]);

  const currentEnv = activeJob?.env_snapshot || savedLog?.env_snapshot || '';
  const isRunning = activeJob && ['queued', 'running', 'resolving_env', 'parsing_outputs'].includes(activeJob.status);

  // Auto-scroll terminal output when new lines arrive
  useEffect(() => {
    if (autoScroll && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [liveEvents, savedLog, scope, activeJob?.id, autoScroll]);

  const handleCopy = async () => {
    if (!currentCommand) return;
    try {
      await navigator.clipboard.writeText(currentCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore */
    }
  };

  const displayEvents = useMemo(() => {
    if (scope === 'all') return liveEvents;
    if (!activeJob) return [];
    const liveForJob = liveEvents.filter((ev) => ev.jobId === activeJob.id);
    if (liveForJob.length > 0) return liveForJob;

    // Synthesize transcript from saved backend logs for historical jobs
    const rows = [];
    if (savedLog?.command_str) {
      rows.push({
        id: `hist-cmd-${activeJob.id}`,
        jobId: activeJob.id,
        pluginId: activeJob.plugin_id,
        type: 'command',
        env: savedLog.env_snapshot,
        text: savedLog.command_str,
      });
    }
    if (savedLog?.stdout) {
      savedLog.stdout
        .split('\n')
        .filter((l) => l.length > 0)
        .forEach((line, i) => {
          rows.push({
            id: `hist-out-${activeJob.id}-${i}`,
            jobId: activeJob.id,
            pluginId: activeJob.plugin_id,
            type: 'stdout',
            text: line,
          });
        });
    }
    if (savedLog?.stderr) {
      savedLog.stderr
        .split('\n')
        .filter((l) => l.length > 0)
        .forEach((line, i) => {
          rows.push({
            id: `hist-err-${activeJob.id}-${i}`,
            jobId: activeJob.id,
            pluginId: activeJob.plugin_id,
            type: 'stderr',
            text: line,
          });
        });
    }
    if (savedLog?.error_message && !savedLog?.stderr?.includes(savedLog.error_message)) {
      rows.push({
        id: `hist-errmsg-${activeJob.id}`,
        jobId: activeJob.id,
        pluginId: activeJob.plugin_id,
        type: 'stderr',
        text: savedLog.error_message,
      });
    }
    if (savedLog?.status) {
      rows.push({
        id: `hist-status-${activeJob.id}`,
        jobId: activeJob.id,
        pluginId: activeJob.plugin_id,
        type: 'status',
        text: `exit status: ${savedLog.status}`,
      });
    }
    return rows;
  }, [scope, activeJob, liveEvents, savedLog]);

  return (
    <aside className={`wb-terminal ${tiled ? 'wb-terminal-tiled' : ''}`} aria-label="Plugin command terminal">
      <div className="term-head">
        <div className="inline-row" style={{ gap: 6 }}>
          <Terminal size={14} color="#2dd4bf" />
          <span className="term-title">Plugin Terminal</span>
          {activeJob && (
            <span
              className="term-status-dot"
              style={{ background: statusColor(activeJob.status) }}
              title={activeJob.status}
            />
          )}
        </div>
        <div className="inline-row" style={{ gap: 3 }}>
          <button
            className={`term-icon-btn ${wrap ? 'active' : ''}`}
            title="Toggle line wrap"
            onClick={() => setWrap((w) => !w)}
          >
            <WrapText size={13} />
          </button>
          <button
            className="term-icon-btn"
            title="Clear live buffer"
            onClick={onClearLive}
          >
            <Trash2 size={13} />
          </button>
          {!tiled && onClose && (
            <button
              className="term-icon-btn"
              title="Close terminal"
              onClick={onClose}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="term-controls">
        <select
          className="term-select"
          value={scope === 'all' ? '__all__' : activeJob?.id || ''}
          onChange={(e) => {
            if (e.target.value === '__all__') {
              setScope('all');
            } else {
              setScope('selected');
              onSelectJob(e.target.value);
            }
          }}
        >
          <option value="__all__">All plugin runs (live stream)</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.plugin_id} · {j.id} ({j.status})
            </option>
          ))}
        </select>
        {isRunning && (
          <button
            className="term-stop-btn"
            title="Cancel running command"
            onClick={() => onCancelJob(activeJob.id)}
          >
            <StopCircle size={13} /> Stop
          </button>
        )}
      </div>

      {scope === 'selected' && activeJob && (
        <div className="term-cmd-card">
          <div className="term-cmd-meta">
            <span>
              <strong>{activeJob.plugin_id}</strong> v{activeJob.plugin_version}
              {currentEnv ? ` · ${currentEnv}` : ''}
            </span>
            <button
              className="term-copy-btn"
              onClick={handleCopy}
              disabled={!currentCommand}
              title="Copy exact command"
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <code className={`term-cmd-text ${wrap ? 'wrap' : ''}`}>
            <span className="term-prompt">$ </span>
            {currentCommand || '(pending command resolution)'}
          </code>
        </div>
      )}

      <div
        ref={bodyRef}
        className={`term-body ${wrap ? 'wrap' : ''}`}
      >
        {displayEvents.length === 0 ? (
          <div className="term-empty">
            No plugin command output yet.
            <br />
            Run any plugin to see its exact command line and live stdout/stderr here.
          </div>
        ) : (
          displayEvents.map((ev) => (
            <div key={ev.id} className={`term-line term-line-${ev.type}`}>
              {scope === 'all' && ev.pluginId && (
                <span className="term-tag">[{ev.pluginId}] </span>
              )}
              {ev.type === 'command' && <span className="term-prompt">$ </span>}
              {ev.type === 'status' && <span className="term-status-prefix">• </span>}
              <span>{ev.text}</span>
            </div>
          ))
        )}
      </div>

      <div className="term-foot">
        <label className="term-autoscroll">
          <input
            type="checkbox"
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
          />
          Auto-scroll
        </label>
        <span>{displayEvents.length} line{displayEvents.length === 1 ? '' : 's'}</span>
      </div>
    </aside>
  );
}
