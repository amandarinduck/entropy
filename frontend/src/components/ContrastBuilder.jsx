import React, { useEffect, useMemo, useState } from 'react';
import { Play, Plus, Save, Trash2, FlaskConical } from 'lucide-react';
import { api } from '../api.js';

function guessCondition(sampleName) {
  const lower = sampleName.toLowerCase();
  if (/(ctrl|control|wt|untreat|mock|vehicle)/.test(lower)) return 'control';
  if (/(treat|ko|mut|stim|drug|ifn|case)/.test(lower)) return 'treated';
  return 'group_a';
}

export default function ContrastBuilder({ projectId, artifacts, onSavedArtifact, onLaunchDE, notify }) {
  const countCandidates = useMemo(
    () => artifacts.filter((a) => ['table_tsv', 'table_csv'].includes(a.artifact_type)),
    [artifacts],
  );

  const [countsId, setCountsId] = useState(() => {
    const preferred = countCandidates.find((a) => a.name.toLowerCase().includes('count'));
    return preferred ? preferred.id : countCandidates[0]?.id || '';
  });
  const [rows, setRows] = useState([
    { sample: 'ctrl_1', condition: 'control', batch: 'B1' },
    { sample: 'ctrl_2', condition: 'control', batch: 'B1' },
    { sample: 'ctrl_3', condition: 'control', batch: 'B1' },
    { sample: 'treat_1', condition: 'treated', batch: 'B1' },
    { sample: 'treat_2', condition: 'treated', batch: 'B1' },
    { sample: 'treat_3', condition: 'treated', batch: 'B1' },
  ]);
  const [sheetName, setSheetName] = useState('samplesheet.tsv');
  const [refLevel, setRefLevel] = useState('control');
  const [testLevel, setTestLevel] = useState('treated');
  const [engine, setEngine] = useState('deseq2');
  const [loadingCols, setLoadingCols] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!countsId || !projectId) return;
    let cancelled = false;
    setLoadingCols(true);
    api
      .viewArtifact(projectId, countsId)
      .then((res) => {
        if (cancelled) return;
        const cols = (res?.data?.columns || []).slice(1); // skip gene ID column
        if (cols.length >= 2) {
          const nextRows = cols.map((col) => ({
            sample: col,
            condition: guessCondition(col),
            batch: 'B1',
          }));
          setRows(nextRows);
          const uniq = Array.from(new Set(nextRows.map((r) => r.condition)));
          if (uniq.length >= 2) {
            setRefLevel(uniq[0]);
            setTestLevel(uniq[1]);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingCols(false);
      });
    return () => {
      cancelled = true;
    };
  }, [countsId, projectId]);

  const levels = useMemo(
    () => Array.from(new Set(rows.map((r) => r.condition.trim()).filter(Boolean))),
    [rows],
  );

  const buildTsv = () => {
    const lines = ['sample\tcondition\tbatch'];
    rows.forEach((r) => {
      if (r.sample.trim()) {
        lines.push(`${r.sample.trim()}\t${r.condition.trim() || 'control'}\t${r.batch.trim() || 'B1'}`);
      }
    });
    return lines.join('\n') + '\n';
  };

  const saveSheet = async () => {
    setSaving(true);
    try {
      const art = await api.createTextArtifact(projectId, {
        name: sheetName.trim() || 'samplesheet.tsv',
        content: buildTsv(),
        folder_name: 'NGS QC & Transcriptomics',
        artifact_type: 'table_tsv',
        metadata: { kind: 'rnaseq_samplesheet', ref_level: refLevel, test_level: testLevel, samples: rows.length },
      });
      notify(`Saved ${art.name} to project`);
      await onSavedArtifact(art);
      return art;
    } catch (err) {
      notify(err.message, true);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndRun = async () => {
    if (!countsId) return notify('Select a raw counts matrix first', true);
    if (refLevel === testLevel) return notify('Reference and test levels must differ', true);
    const metaArt = await saveSheet();
    if (!metaArt) return;
    onLaunchDE(
      engine,
      { counts: [countsId], metadata: [metaArt.id] },
      { condition_col: 'condition', ref_level: refLevel, test_level: testLevel },
    );
  };

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FlaskConical size={17} color="var(--accent)" /> RNA-seq Sample-Sheet &amp; Contrast Builder
          </h2>
          <p className="wb-card-sub">
            Map count-matrix columns to experimental conditions, save a reproducible <code>samplesheet.tsv</code> artifact, and launch DESeq2 or PyDESeq2.
          </p>
        </div>
      </div>

      <div className="inline-row" style={{ marginBottom: 14 }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div className="form-label" style={{ marginBottom: 4 }}>Raw Counts Matrix</div>
          <select className="select" value={countsId} onChange={(e) => setCountsId(e.target.value)}>
            <option value="">Select counts TSV/CSV...</option>
            {countCandidates.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
        <div style={{ width: 190 }}>
          <div className="form-label" style={{ marginBottom: 4 }}>Output Sample Sheet Name</div>
          <input className="input" value={sheetName} onChange={(e) => setSheetName(e.target.value)} />
        </div>
        <div style={{ width: 190 }}>
          <div className="form-label" style={{ marginBottom: 4 }}>DE Engine Plugin</div>
          <select className="select" value={engine} onChange={(e) => setEngine(e.target.value)}>
            <option value="deseq2">DESeq2 (R / Bioconductor)</option>
            <option value="pydeseq2">PyDESeq2 (Python)</option>
          </select>
        </div>
      </div>

      <div className="inline-row" style={{ marginBottom: 14 }}>
        <div style={{ width: 180 }}>
          <div className="form-label" style={{ marginBottom: 4 }}>Reference (Baseline)</div>
          <select className="select" value={refLevel} onChange={(e) => setRefLevel(e.target.value)}>
            {levels.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>
        <div style={{ width: 180 }}>
          <div className="form-label" style={{ marginBottom: 4 }}>Test (Treatment)</div>
          <select className="select" value={testLevel} onChange={(e) => setTestLevel(e.target.value)}>
            {levels.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>
        <div style={{ alignSelf: 'flex-end', marginLeft: 'auto' }} className="inline-row">
          <button
            className="btn btn-sm"
            onClick={() => setRows((prev) => [...prev, { sample: `sample_${prev.length + 1}`, condition: refLevel || 'control', batch: 'B1' }])}
          >
            <Plus size={13} /> Add Sample
          </button>
          <button className="btn btn-sm" onClick={saveSheet} disabled={saving}>
            <Save size={13} /> Save Sheet
          </button>
          <button className="btn btn-sm btn-primary" onClick={handleSaveAndRun} disabled={saving || loadingCols}>
            <Play size={13} /> Save &amp; Run {engine === 'deseq2' ? 'DESeq2' : 'PyDESeq2'}
          </button>
        </div>
      </div>

      <div className="data-table-wrap" style={{ maxHeight: 340 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Sample ID</th>
              <th>Condition</th>
              <th>Batch</th>
              <th style={{ width: 42 }}></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, idx) => (
              <tr key={idx}>
                <td>
                  <input
                    className="input"
                    value={r.sample}
                    onChange={(e) => setRows((prev) => prev.map((x, i) => (i === idx ? { ...x, sample: e.target.value } : x)))}
                  />
                </td>
                <td>
                  <input
                    className="input"
                    value={r.condition}
                    onChange={(e) => setRows((prev) => prev.map((x, i) => (i === idx ? { ...x, condition: e.target.value } : x)))}
                  />
                </td>
                <td>
                  <input
                    className="input"
                    value={r.batch}
                    onChange={(e) => setRows((prev) => prev.map((x, i) => (i === idx ? { ...x, batch: e.target.value } : x)))}
                  />
                </td>
                <td>
                  <button
                    className="btn-icon"
                    title="Remove sample"
                    onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={13} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
