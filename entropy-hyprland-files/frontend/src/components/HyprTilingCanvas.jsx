import React, { useCallback, useRef } from 'react';
import {
  ArrowLeftRight,
  Columns2,
  Maximize2,
  Minimize2,
  RotateCw,
  Rows2,
  X,
} from 'lucide-react';
import { clampRatio, findLeaf, listLeaves } from '../tiling/bsp.js';

function SplitBranch({
  node,
  focusedId,
  zoomedId,
  totalLeaves,
  leafRefs,
  onFocus,
  onResize,
  onSplit,
  onToggleOrientation,
  onSwap,
  onZoom,
  onClose,
  renderMeta,
  renderBody,
}) {
  const containerRef = useRef(null);

  const handleDragStart = useCallback(
    (e) => {
      e.preventDefault();
      const wrap = containerRef.current;
      if (!wrap) return;
      const rect = wrap.getBoundingClientRect();
      const gutter = e.currentTarget;
      gutter.classList.add('active');
      document.body.style.cursor = node.dir === 'row' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';

      const onMove = (ev) => {
        const raw =
          node.dir === 'row'
            ? (ev.clientX - rect.left) / Math.max(1, rect.width)
            : (ev.clientY - rect.top) / Math.max(1, rect.height);
        onResize(node.id, clampRatio(raw));
      };
      const onUp = () => {
        gutter.classList.remove('active');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [node.dir, node.id, onResize],
  );

  if (node.type === 'leaf') {
    const isFocused = focusedId === node.id;
    const isZoomed = zoomedId === node.id;
    const meta = renderMeta(node);

    return (
      <section
        ref={(el) => {
          if (el) leafRefs.current[node.id] = el;
          else delete leafRefs.current[node.id];
        }}
        className={`hypr-tile ${isFocused ? 'focused' : ''} ${meta.darkSurface ? 'dark-surface' : ''}`}
        onPointerDownCapture={() => {
          if (focusedId !== node.id) onFocus(node.id);
        }}
        aria-label={meta.title}
      >
        <div className="hypr-tile-bar">
          <div className="hypr-tile-title">
            <span className={`hypr-focus-dot ${isFocused ? 'active' : ''}`} />
            {meta.icon}
            <span className="hypr-tile-name" title={meta.title}>{meta.title}</span>
            {meta.badge && <span className={`badge ${meta.badgeClass || 'badge-neutral'}`}>{meta.badge}</span>}
            {isZoomed && <span className="badge badge-teal">Zoomed · Alt+Z</span>}
          </div>

          <div className="hypr-tile-actions">
            {meta.extraActions}
            <button
              className="hypr-btn"
              title="Split right (Alt+V)"
              aria-label="Split right"
              onClick={(e) => {
                e.stopPropagation();
                onSplit(node.id, 'row');
              }}
            >
              <Columns2 size={12} />
            </button>
            <button
              className="hypr-btn"
              title="Split down (Alt+H)"
              aria-label="Split down"
              onClick={(e) => {
                e.stopPropagation();
                onSplit(node.id, 'col');
              }}
            >
              <Rows2 size={12} />
            </button>
            {totalLeaves > 1 && (
              <>
                <button
                  className="hypr-btn hypr-btn-secondary"
                  title="Toggle split orientation (Alt+E)"
                  aria-label="Toggle split orientation"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleOrientation(node.id);
                  }}
                >
                  <RotateCw size={11} />
                </button>
                <button
                  className="hypr-btn hypr-btn-secondary"
                  title="Swap with neighbor (Alt+S)"
                  aria-label="Swap tile"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSwap(node.id);
                  }}
                >
                  <ArrowLeftRight size={11} />
                </button>
              </>
            )}
            <button
              className={`hypr-btn ${isZoomed ? 'active' : ''}`}
              title={isZoomed ? 'Restore tile layout (Alt+Z)' : 'Zoom tile monocle (Alt+Z)'}
              aria-label="Toggle tile zoom"
              onClick={(e) => {
                e.stopPropagation();
                onZoom(node.id);
              }}
            >
              {isZoomed ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
            </button>
            <button
              className="hypr-btn hypr-btn-close"
              title="Close tile (Alt+Q)"
              aria-label="Close tile"
              onClick={(e) => {
                e.stopPropagation();
                onClose(node.id);
              }}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div className={`hypr-tile-body ${meta.noPadding ? 'no-pad' : ''}`}>
          {renderBody(node, isFocused)}
        </div>
      </section>
    );
  }

  return (
    <div ref={containerRef} className={`hypr-split hypr-split-${node.dir}`}>
      <div className="hypr-branch" style={{ flex: `${node.ratio} 1 0%` }}>
        <SplitBranch
          node={node.first}
          focusedId={focusedId}
          zoomedId={zoomedId}
          totalLeaves={totalLeaves}
          leafRefs={leafRefs}
          onFocus={onFocus}
          onResize={onResize}
          onSplit={onSplit}
          onToggleOrientation={onToggleOrientation}
          onSwap={onSwap}
          onZoom={onZoom}
          onClose={onClose}
          renderMeta={renderMeta}
          renderBody={renderBody}
        />
      </div>

      <div
        className={`hypr-gutter hypr-gutter-${node.dir}`}
        onPointerDown={handleDragStart}
        role="separator"
        aria-orientation={node.dir === 'row' ? 'vertical' : 'horizontal'}
        title="Drag to resize tiles"
      >
        <div className="hypr-gutter-pill" />
      </div>

      <div className="hypr-branch" style={{ flex: `${1 - node.ratio} 1 0%` }}>
        <SplitBranch
          node={node.second}
          focusedId={focusedId}
          zoomedId={zoomedId}
          totalLeaves={totalLeaves}
          leafRefs={leafRefs}
          onFocus={onFocus}
          onResize={onResize}
          onSplit={onSplit}
          onToggleOrientation={onToggleOrientation}
          onSwap={onSwap}
          onZoom={onZoom}
          onClose={onClose}
          renderMeta={renderMeta}
          renderBody={renderBody}
        />
      </div>
    </div>
  );
}

export default function HyprTilingCanvas({
  tree,
  focusedId,
  zoomedId,
  leafRefs,
  onFocus,
  onResize,
  onSplit,
  onToggleOrientation,
  onSwap,
  onZoom,
  onClose,
  renderMeta,
  renderBody,
}) {
  const leaves = listLeaves(tree);
  const zoomedNode = zoomedId ? findLeaf(tree, zoomedId) : null;

  return (
    <div className="hypr-canvas">
      <SplitBranch
        node={zoomedNode || tree}
        focusedId={focusedId}
        zoomedId={zoomedNode ? zoomedId : null}
        totalLeaves={leaves.length}
        leafRefs={leafRefs}
        onFocus={onFocus}
        onResize={onResize}
        onSplit={onSplit}
        onToggleOrientation={onToggleOrientation}
        onSwap={onSwap}
        onZoom={onZoom}
        onClose={onClose}
        renderMeta={renderMeta}
        renderBody={renderBody}
      />
    </div>
  );
}
