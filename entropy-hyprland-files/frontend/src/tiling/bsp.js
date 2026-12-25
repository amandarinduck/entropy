/**
 * Hyprland-style Binary Space Partitioning (BSP / Dwindle) tiling tree engine.
 * Pure immutable tree operations for splitting, closing, swapping, resizing,
 * orientation-toggling, and geometric directional focus navigation.
 */

let _seq = 1;
export function nextTileId(prefix = 'tile') {
  _seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${_seq}`;
}

export function makeLeaf(kind, extra = {}) {
  return {
    id: nextTileId('pane'),
    type: 'leaf',
    kind,
    ...extra,
  };
}

export function makeSplit(dir, ratio, first, second) {
  return {
    id: nextTileId('split'),
    type: 'split',
    dir, // 'row' (left | right) or 'col' (top / bottom)
    ratio: clampRatio(ratio),
    first,
    second,
  };
}

export function clampRatio(r) {
  return Math.min(0.84, Math.max(0.16, Number.isFinite(r) ? r : 0.5));
}

export function listLeaves(node, acc = []) {
  if (!node) return acc;
  if (node.type === 'leaf') {
    acc.push(node);
    return acc;
  }
  listLeaves(node.first, acc);
  listLeaves(node.second, acc);
  return acc;
}

export function findLeaf(node, id) {
  if (!node) return null;
  if (node.type === 'leaf') return node.id === id ? node : null;
  return findLeaf(node.first, id) || findLeaf(node.second, id);
}

export function findLeafBy(node, predicate) {
  if (!node) return null;
  if (node.type === 'leaf') return predicate(node) ? node : null;
  return findLeafBy(node.first, predicate) || findLeafBy(node.second, predicate);
}

export function updateLeaf(node, id, updater) {
  if (!node) return node;
  if (node.type === 'leaf') {
    if (node.id !== id) return node;
    const patch = typeof updater === 'function' ? updater(node) : updater;
    return { ...node, ...patch, id: node.id, type: 'leaf' };
  }
  const f = updateLeaf(node.first, id, updater);
  const s = updateLeaf(node.second, id, updater);
  if (f === node.first && s === node.second) return node;
  return { ...node, first: f, second: s };
}

export function splitLeaf(node, targetId, dir, newLeaf, ratio = 0.5) {
  if (!node) return newLeaf;
  if (node.type === 'leaf') {
    if (node.id !== targetId) return node;
    return makeSplit(dir, ratio, node, newLeaf);
  }
  const f = splitLeaf(node.first, targetId, dir, newLeaf, ratio);
  const s = splitLeaf(node.second, targetId, dir, newLeaf, ratio);
  if (f === node.first && s === node.second) return node;
  return { ...node, first: f, second: s };
}

function firstLeafId(node) {
  if (!node) return null;
  if (node.type === 'leaf') return node.id;
  return firstLeafId(node.first) || firstLeafId(node.second);
}

export function closeLeaf(node, targetId) {
  let siblingFocus = null;
  function prune(cur) {
    if (!cur) return null;
    if (cur.type === 'leaf') return cur.id === targetId ? null : cur;
    const f = prune(cur.first);
    const s = prune(cur.second);
    if (!f && !s) return null;
    if (!f) {
      if (!siblingFocus) siblingFocus = firstLeafId(s);
      return s;
    }
    if (!s) {
      if (!siblingFocus) siblingFocus = firstLeafId(f);
      return f;
    }
    if (f === cur.first && s === cur.second) return cur;
    return { ...cur, first: f, second: s };
  }
  const tree = prune(node);
  return { tree, fallbackFocusId: siblingFocus || firstLeafId(tree) };
}

export function swapWithSibling(node, targetId) {
  if (!node || node.type === 'leaf') return node;
  if (node.first.id === targetId || node.second.id === targetId) {
    return { ...node, first: node.second, second: node.first };
  }
  const f = swapWithSibling(node.first, targetId);
  const s = swapWithSibling(node.second, targetId);
  if (f === node.first && s === node.second) return node;
  return { ...node, first: f, second: s };
}

export function toggleSplitOrientation(node, targetId) {
  if (!node || node.type === 'leaf') return node;
  if (node.first.id === targetId || node.second.id === targetId) {
    return { ...node, dir: node.dir === 'row' ? 'col' : 'row' };
  }
  const f = toggleSplitOrientation(node.first, targetId);
  const s = toggleSplitOrientation(node.second, targetId);
  if (f === node.first && s === node.second) return node;
  return { ...node, first: f, second: s };
}

export function setSplitRatio(node, splitId, ratio) {
  if (!node || node.type === 'leaf') return node;
  if (node.id === splitId) {
    return { ...node, ratio: clampRatio(ratio) };
  }
  const f = setSplitRatio(node.first, splitId, ratio);
  const s = setSplitRatio(node.second, splitId, ratio);
  if (f === node.first && s === node.second) return node;
  return { ...node, first: f, second: s };
}

/** Hyprland dwindle heuristic: split along the pane's longer axis. */
export function dwindleDirectionForRect(rect) {
  if (!rect || !rect.width || !rect.height) return 'row';
  return rect.width >= rect.height ? 'row' : 'col';
}

/** Hyprland directional focus navigation (movefocus l / r / u / d). */
export function findNeighborInDirection(leafRects, currentId, direction) {
  const cur = leafRects[currentId];
  if (!cur) return null;
  const cx = cur.left + cur.width / 2;
  const cy = cur.top + cur.height / 2;
  let bestId = null;
  let bestScore = Infinity;

  for (const [id, r] of Object.entries(leafRects)) {
    if (id === currentId || !r) continue;
    const rx = r.left + r.width / 2;
    const ry = r.top + r.height / 2;
    const dx = rx - cx;
    const dy = ry - cy;

    let primary = 0;
    let secondary = 0;
    if (direction === 'left') {
      if (rx >= cur.left + 4) continue;
      primary = Math.abs(cur.left - r.right);
      secondary = Math.abs(dy);
    } else if (direction === 'right') {
      if (rx <= cur.right - 4) continue;
      primary = Math.abs(r.left - cur.right);
      secondary = Math.abs(dy);
    } else if (direction === 'up') {
      if (ry >= cur.top + 4) continue;
      primary = Math.abs(cur.top - r.bottom);
      secondary = Math.abs(dx);
    } else if (direction === 'down') {
      if (ry <= cur.bottom - 4) continue;
      primary = Math.abs(r.top - cur.bottom);
      secondary = Math.abs(dx);
    }
    const score = primary * 3 + secondary;
    if (score < bestScore) {
      bestScore = score;
      bestId = id;
    }
  }
  return bestId;
}
