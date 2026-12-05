/* Uniform-grid broad phase: world-pixel AABBs, identity-based entries and deduplicated queries. */
class SpatialHash {
  constructor(cellSize) {
    if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('Invalid cell size');
    this.cellSize = cellSize;
    this.cells = new Map();
    this.entries = new Map();
  }

  // Inclusive cell coverage is conservative; callers perform exact collision checks.
  range(x0, y0, x1, y1) {
    const size = this.cellSize;
    return [Math.floor(x0 / size), Math.floor(y0 / size),
      Math.floor(x1 / size), Math.floor(y1 / size)];
  }

  *keys([x0, y0, x1, y1]) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) yield `${x},${y}`;
    }
  }

  set(item, x0, y0, x1, y1) {
    const range = this.range(x0, y0, x1, y1);
    const previous = this.entries.get(item);
    // Movement within the same occupied cells needs no bucket mutations.
    if (previous && previous.every((value, i) => value === range[i])) return;
    this.remove(item);
    this.entries.set(item, range);
    for (const key of this.keys(range)) {
      if (!this.cells.has(key)) this.cells.set(key, new Set());
      this.cells.get(key).add(item);
    }
  }

  remove(item) {
    const range = this.entries.get(item);
    if (!range) return;
    for (const key of this.keys(range)) {
      const bucket = this.cells.get(key);
      bucket.delete(item);
      if (!bucket.size) this.cells.delete(key);
    }
    this.entries.delete(item);
  }

  query(x0, y0, x1, y1) {
    const candidates = new Set();
    for (const key of this.keys(this.range(x0, y0, x1, y1))) {
      const bucket = this.cells.get(key);
      if (bucket) for (const item of bucket) candidates.add(item);
    }
    return candidates;
  }

  clear() {
    this.cells.clear();
    this.entries.clear();
  }
}
