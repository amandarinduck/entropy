import React from 'react';

export default function TableViewer({ artifact, data }) {
  const cols = data.columns || [];
  const rows = data.rows || [];
  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title">{artifact.name}</h2>
          <p className="wb-card-sub">
            Showing {rows.length} of {data.total_rows ?? rows.length} rows
          </p>
        </div>
      </div>
      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              {cols.map((c) => <th key={c}>{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {cols.map((c) => <td key={c}>{String(r[c] ?? '')}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
