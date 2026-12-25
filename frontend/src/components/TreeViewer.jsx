import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';

function parseNewick(input) {
  const s = (input || '').trim().replace(/;$/, '');
  let i = 0;

  function readToken() {
    let tok = '';
    while (i < s.length && !'(),:'.includes(s[i])) {
      tok += s[i++];
    }
    return tok.trim();
  }

  function parseNode() {
    const node = { name: '', length: 0, support: '', children: [] };
    if (s[i] === '(') {
      i++;
      while (true) {
        node.children.push(parseNode());
        if (s[i] === ',') i++;
        else break;
      }
      if (s[i] === ')') i++;
      node.support = readToken();
    } else {
      node.name = readToken();
    }
    if (s[i] === ':') {
      i++;
      const num = parseFloat(readToken());
      node.length = Number.isFinite(num) ? num : 0;
    }
    return node;
  }

  if (!s) return null;
  return parseNode();
}

function layoutTree(root, useLengths) {
  if (!root) return { nodes: [], links: [], maxX: 1, leafCount: 0 };
  let leafIdx = 0;
  let maxDepth = 0;

  function assign(node, depth) {
    const d = depth + (useLengths ? Math.max(node.length, 0.005) : 1);
    node._depth = depth === 0 && !node.length ? 0 : d;
    if (node._depth > maxDepth) maxDepth = node._depth;
    if (!node.children.length) {
      node._y = leafIdx++;
    } else {
      node.children.forEach((c) => assign(c, node._depth));
      node._y = node.children.reduce((acc, c) => acc + c._y, 0) / node.children.length;
    }
  }

  assign(root, 0);
  const nodes = [];
  const links = [];

  function collect(node) {
    nodes.push(node);
    node.children.forEach((c) => {
      links.push({ parent: node, child: c });
      collect(c);
    });
  }
  collect(root);
  return { nodes, links, maxX: Math.max(maxDepth, 0.1), leafCount: Math.max(leafIdx, 1) };
}

export default function TreeViewer({ artifact, data }) {
  const [useLengths, setUseLengths] = useState(true);
  const parsed = useMemo(() => parseNewick(data.newick), [data.newick]);
  const layout = useMemo(() => layoutTree(parsed, useLengths), [parsed, useLengths]);

  const width = 760;
  const height = Math.max(280, layout.leafCount * 46 + 60);
  const padLeft = 36;
  const padRight = 210;
  const sx = (d) => padLeft + (d / layout.maxX) * (width - padLeft - padRight);
  const sy = (y) => 36 + y * 46;

  const downloadNwk = () => {
    const blob = new Blob([data.newick || ''], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.name || 'tree.nwk';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title">{artifact.name}</h2>
          <p className="wb-card-sub">
            Phylogenetic tree · {layout.leafCount} taxa · Newick interactive viewer
          </p>
        </div>
        <div className="inline-row">
          <div className="wb-nav-pills">
            <button className={`wb-nav-pill ${useLengths ? 'active' : ''}`} onClick={() => setUseLengths(true)}>
              Phylogram
            </button>
            <button className={`wb-nav-pill ${!useLengths ? 'active' : ''}`} onClick={() => setUseLengths(false)}>
              Cladogram
            </button>
          </div>
          <button className="btn btn-sm" onClick={downloadNwk}>
            <Download size={13} /> Newick
          </button>
        </div>
      </div>

      <div style={{ overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8, background: '#fff', padding: 8 }}>
        {!parsed ? (
          <div className="empty-state">Could not parse Newick string.</div>
        ) : (
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
            {layout.links.map((lk, idx) => {
              const x1 = sx(lk.parent._depth);
              const y1 = sy(lk.parent._y);
              const x2 = sx(lk.child._depth);
              const y2 = sy(lk.child._y);
              return (
                <path
                  key={idx}
                  d={`M ${x1} ${y1} L ${x1} ${y2} L ${x2} ${y2}`}
                  fill="none"
                  stroke="#334155"
                  strokeWidth="1.8"
                />
              );
            })}
            {layout.nodes.map((n, idx) => {
              const x = sx(n._depth);
              const y = sy(n._y);
              const isLeaf = !n.children.length;
              return (
                <g key={idx}>
                  <circle cx={x} cy={y} r={isLeaf ? 4 : 3} fill={isLeaf ? '#0f766e' : '#64748b'} />
                  {isLeaf && (
                    <text x={x + 10} y={y + 4} fontSize="12" fontWeight="500" fill="#14202b" fontFamily="var(--font-mono)">
                      {n.name}
                    </text>
                  )}
                  {!isLeaf && n.support && (
                    <text x={x - 5} y={y - 6} textAnchor="end" fontSize="10" fontWeight="600" fill="#0369a1">
                      {n.support}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
}
