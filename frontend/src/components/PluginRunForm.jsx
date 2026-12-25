import React, { useState } from 'react';
import { X, Play } from 'lucide-react';

export default function PluginRunForm({ pluginRec, artifacts, initialInputs = {}, initialParams = {}, onClose, onSubmit }) {
  const m = pluginRec.manifest;
  const props = m.params_schema?.properties || {};

  const [inputs, setInputs] = useState(() => {
    const out = {};
    (m.inputs || []).forEach((inp) => {
      if (initialInputs[inp.name]?.length) {
        out[inp.name] = initialInputs[inp.name][0];
      } else {
        const match = artifacts.find((a) => inp.artifact_types.includes(a.artifact_type));
        out[inp.name] = match ? match.id : '';
      }
    });
    return out;
  });

  const [params, setParams] = useState(() => {
    const out = {};
    Object.entries(props).forEach(([k, p]) => {
      if (initialParams[k] !== undefined) out[k] = initialParams[k];
      else out[k] = p.default !== undefined ? p.default : p.type === 'boolean' ? false : '';
    });
    return out;
  });

  const handleSubmit = (e) => {
    e.preventDefault();
    const mappedInputs = {};
    Object.entries(inputs).forEach(([k, v]) => {
      if (v) mappedInputs[k] = [v];
    });
    const typedParams = {};
    Object.entries(params).forEach(([k, v]) => {
      const schema = props[k] || {};
      if (schema.type === 'integer') typedParams[k] = Number(v);
      else if (schema.type === 'number') typedParams[k] = parseFloat(v);
      else if (schema.type === 'boolean') typedParams[k] = Boolean(v);
      else typedParams[k] = v;
    });
    onSubmit(m.id, mappedInputs, typedParams);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="inline-row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 15 }}>{m.name}</h3>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              {m.license} · {m.runtime.backend} · Status: {pluginRec.health_status}
            </div>
          </div>
          <button className="btn-icon" onClick={onClose}><X size={16} /></button>
        </div>

        {pluginRec.health_status !== 'ready' && (
          <div style={{ fontSize: 12, background: 'var(--amber-soft)', color: 'var(--amber)', padding: '8px 10px', borderRadius: 6, marginBottom: 12 }}>
            {pluginRec.health_message}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          {(m.inputs || []).length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div className="panel-title" style={{ marginBottom: 8 }}>Inputs</div>
              {m.inputs.map((inp) => {
                const eligible = artifacts.filter((a) => inp.artifact_types.includes(a.artifact_type));
                return (
                  <div className="form-field" key={inp.name}>
                    <label className="form-label">
                      {inp.label} {inp.required && <span style={{ color: 'var(--red)' }}>*</span>}
                    </label>
                    <select
                      className="select"
                      value={inputs[inp.name] || ''}
                      onChange={(e) => setInputs({ ...inputs, [inp.name]: e.target.value })}
                      required={inp.required}
                    >
                      <option value="">Select artifact...</option>
                      {(eligible.length ? eligible : artifacts).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.artifact_type})
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          )}

          {Object.keys(props).length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div className="panel-title" style={{ marginBottom: 8 }}>Parameters</div>
              {Object.entries(props).map(([key, schema]) => (
                <div className="form-field" key={key}>
                  {schema.type === 'boolean' ? (
                    <label className="inline-row" style={{ fontSize: 12.5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(params[key])}
                        onChange={(e) => setParams({ ...params, [key]: e.target.checked })}
                      />
                      {schema.title || key}
                    </label>
                  ) : (
                    <>
                      <label className="form-label">{schema.title || key}</label>
                      {schema.enum ? (
                        <select
                          className="select"
                          value={params[key]}
                          onChange={(e) => setParams({ ...params, [key]: e.target.value })}
                        >
                          {schema.enum.map((opt) => (
                            <option key={opt} value={opt}>{opt}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="input"
                          type={schema.type === 'integer' || schema.type === 'number' ? 'number' : 'text'}
                          step={schema.type === 'number' ? 'any' : undefined}
                          value={params[key]}
                          onChange={(e) => setParams({ ...params, [key]: e.target.value })}
                        />
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="inline-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary">
              <Play size={13} /> {m.runtime.backend === 'external_gui' ? 'Launch Viewer' : 'Start Job'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
