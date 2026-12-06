/* Tests run the real spatial index and WorldScene collision methods without Phaser rendering. */
const { test } = require('node:test');
const { performance } = require('node:perf_hooks');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const context = vm.createContext({ Phaser: { Scene: class {} }, TS: 32,
  BLOCKING: new Set([1]), px: x => x * 32 + 16, py: y => y * 32 + 30, Math, Set, Map });
for (const file of ['js/core/spatialHash.js', 'js/scenes/World.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
}
const SpatialHash = vm.runInContext('SpatialHash', context);
const WorldScene = vm.runInContext('WorldScene', context);

function fixture(rects = [], npcs = [], cellSize = 64) {
  const scene = new WorldScene();
  scene.M = { w: 100, h: 100, grid: Array.from({ length: 100 }, () => Array(100).fill(0)) };
  scene.M.grid[1][1] = 1;
  scene.rects = rects.slice();
  scene.npcs = npcs;
  scene.events = new EventEmitter();
  scene.initCollisionIndexes(cellSize);
  for (const q of rects) scene.staticCollision.set(q, q.x0, q.y0, q.x1, q.y1);
  for (const n of npcs) scene.syncNpcCollision(n);
  return scene;
}

// Original narrow phase, retained as an independent regression oracle.
function original(scene, x, y, withNpc = true, r = 4) {
  const x0 = x - r, x1 = x + r, y0 = y - 4, y1 = y;
  if (scene.tileBlocked(Math.floor(x0 / 32), Math.floor((y1 - 1) / 32)) ||
      scene.tileBlocked(Math.floor(x1 / 32), Math.floor((y1 - 1) / 32)) ||
      scene.tileBlocked(Math.floor(x0 / 32), Math.floor(y0 / 32)) ||
      scene.tileBlocked(Math.floor(x1 / 32), Math.floor(y0 / 32))) return false;
  for (const q of scene.rects) if (x1 > q.x0 && x0 < q.x1 && y1 > q.y0 && y0 < q.y1) return false;
  if (withNpc) for (const n of scene.npcs) {
    if (n.def && !n.follow && Math.abs(x - n.x) < (n.big ? 24 : 9) && Math.abs(y - n.y) < 5) return false;
  }
  return true;
}

test('spanning cells, negative coordinates, deduplication and removal', () => {
  const index = new SpatialHash(64), item = {};
  index.set(item, -10, -10, 70, 70);
  assert.equal(index.query(-20, -20, 80, 80).size, 1);
  assert.ok(index.query(64, 64, 64, 64).has(item));
  index.set(item, 300, 300, 310, 310);
  assert.equal(index.query(-20, -20, 80, 80).size, 0);
  assert.ok(index.query(305, 305, 305, 305).has(item));
  index.remove(item);
  index.remove(item);
  assert.equal(index.cells.size, 0);
  assert.equal(index.entries.size, 0);
  index.set(item, 0, 0, 128, 128);
  index.clear();
  assert.equal(index.query(0, 0, 128, 128).size, 0);
});

test('tile boundaries, strict overlap, custom radius, NPC and follower rules', () => {
  const npc = { def: {}, x: 200, y: 200, big: true };
  const scene = fixture([{ x0: 64, y0: 90, x1: 100, y1: 110 }], [npc]);
  assert.equal(scene.canStand(60, 100), true); // touching a rectangle is permitted
  assert.equal(scene.canStand(60.1, 100), false);
  assert.equal(scene.canStand(60, 100, false, 5), false);
  assert.equal(scene.canStand(48, 48), false); // blocked tile
  assert.equal(scene.canStand(0, 0), false);
  assert.equal(scene.canStand(176, 200), true); // exact NPC boundary
  assert.equal(scene.canStand(176.1, 200), false);
  assert.equal(scene.canStand(200, 205), true);
  assert.equal(scene.canStand(200, 200, false), true);
  npc.follow = true;
  scene.syncNpcCollision(npc);
  assert.equal(scene.canStand(200, 200), true);
  npc.follow = false;
  npc.big = false;
  scene.syncNpcCollision(npc);
  assert.equal(scene.canStand(200, 200), false);
  assert.equal(scene.canStand(210, 200), true);
});

test('NPC movement, scripted placement, follow toggling and collider removal', async () => {
  const npc = { id: 'sib', def: {}, isSib: true, sheet: 'player_sister', x: 200, y: 200, dir: 'down',
    spr: { setPosition() { return this; }, setDepth() { return this; } } };
  const gate = { x0: 300, x1: 330, y0: 290, y1: 310 };
  const scene = fixture([gate], [npc]);
  scene.setMoving = () => {};
  scene.actors = { sib: npc };
  scene.defineEvents();
  scene.stepToward(npc, 400, 200, 200, 1, true);
  assert.equal(scene.canStand(200, 200), true);
  assert.equal(scene.canStand(400, 200), false);
  await scene.ev.follow({ on: true });
  assert.equal(scene.canStand(400, 200), true);
  await scene.ev.follow({ on: false });
  assert.equal(scene.canStand(400, 200), false);
  await scene.ev.place({ who: 'sib', to: [20, 20] });
  assert.equal(scene.canStand(400, 200), true);
  assert.equal(scene.canStand(656, 670), false);
  assert.equal(scene.canStand(315, 300), false);
  scene.removeCollider(gate);
  scene.removeCollider(gate);
  assert.equal(scene.canStand(315, 300), true);
  assert.equal(scene.rects.length, 0);
  // New map index must not retain earlier map objects.
  const next = fixture();
  assert.equal(next.canStand(400, 200), true);
});

test('seeded differential regression across fractional queries and moving NPCs', () => {
  let seed = 123456;
  const rand = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const rects = Array.from({ length: 400 }, () => {
    const x0 = rand() * 3100, y0 = rand() * 3100;
    return { x0, y0, x1: x0 + 1 + rand() * 90, y1: y0 + 1 + rand() * 90 };
  });
  const npcs = Array.from({ length: 40 }, (_, i) => ({
    def: {}, x: rand() * 3100, y: rand() * 3100, big: i % 5 === 0, follow: i % 7 === 0
  }));
  const scene = fixture(rects, npcs);
  for (let i = 0; i < 8000; i++) {
    if (i % 25 === 0) {
      const n = npcs[i % npcs.length];
      n.x = rand() * 3100; n.y = rand() * 3100;
      n.follow = !n.follow;
      scene.syncNpcCollision(n);
    }
    const x = rand() * 3220 - 10, y = rand() * 3220 - 10, r = i % 13 + 1;
    assert.equal(scene.canStand(x, y, i % 2 === 0, r), original(scene, x, y, i % 2 === 0, r));
  }
});

test('overlapping multi-cell obstacles remain independent after removal', () => {
  const a = { x0: 55, y0: 55, x1: 140, y1: 140 };
  const b = { x0: 60, y0: 60, x1: 135, y1: 135 };
  for (const size of [32, 64, 128]) {
    const scene = fixture([a, b], [], size);
    assert.equal(scene.staticCollision.query(63, 63, 129, 129).size, 2);
    for (const x of [63.99, 64, 64.01, 127.99, 128, 128.01]) {
      assert.equal(scene.canStand(x, 80), false);
      assert.equal(scene.canStand(x, 80), original(scene, x, 80));
    }
    scene.removeCollider(a);
    assert.equal(scene.canStand(70, 80), false);
    scene.removeCollider(b);
    assert.equal(scene.canStand(70, 80), true);
  }
});

test('scene shutdown clears both indexes and restart uses fresh indexes', () => {
  const rect = { x0: 90, y0: 90, x1: 110, y1: 110 };
  const npc = { def: {}, x: 200, y: 200 };
  const scene = fixture([rect], [npc]);
  const oldStatic = scene.staticCollision, oldNpc = scene.npcCollision;
  scene.events.emit('shutdown');
  for (const index of [oldStatic, oldNpc]) {
    assert.equal(index.entries.size, 0);
    assert.equal(index.cells.size, 0);
  }
  // Simulate the same World scene being restarted on a different map.
  scene.rects = []; scene.npcs = [];
  scene.initCollisionIndexes();
  assert.notEqual(scene.staticCollision, oldStatic);
  assert.notEqual(scene.npcCollision, oldNpc);
  assert.equal(scene.canStand(100, 100), true);
  assert.equal(scene.canStand(200, 200), true);
  scene.syncNpcCollision({ def: {}, x: 250, y: 250 });
  assert.equal(scene.canStand(250, 250), false);
  scene.events.emit('shutdown');
  assert.equal(scene.npcCollision.entries.size, 0);
});

// Count actual visited candidates, including early exits, outside timed runs.
function countChecks(scene, run, indexed) {
  let checks = 0;
  const count = items => ({ *[Symbol.iterator]() {
    for (const item of items) { checks++; yield item; }
  } });
  const rects = scene.rects, npcs = scene.npcs;
  const indexes = [scene.staticCollision, scene.npcCollision];
  const queries = indexes.map(index => index.query);
  try {
    if (indexed) indexes.forEach((index, i) => {
      index.query = (...args) => count(queries[i].apply(index, args));
    });
    else { scene.rects = count(rects); scene.npcs = count(npcs); }
    run();
  } finally {
    scene.rects = rects; scene.npcs = npcs;
    if (indexed) indexes.forEach(index => { delete index.query; });
  }
  return checks;
}

function medianTime(run) {
  run(); run(); // warm up both implementations
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now(); run(); samples.push(performance.now() - start);
  }
  return samples.sort((a, b) => a - b)[2];
}

test('benchmark actual comparisons and median execution time for three cell sizes', () => {
  const rects = Array.from({ length: 900 }, (_, i) => {
    const x0 = 32 + (i % 30) * 96, y0 = 32 + Math.floor(i / 30) * 96;
    return { x0, y0, x1: x0 + 16, y1: y0 + 16 };
  });
  const npcs = Array.from({ length: 40 }, (_, i) => ({
    def: {}, x: 120 + (i * 137 % 2500), y: 120 + (i * 211 % 2500), big: i % 5 === 0
  }));
  const points = Array.from({ length: 1000 }, (_, i) => [
    100 + (i * 73 % 2700), 100 + (i * 137 % 2700)
  ]).concat(npcs.map(n => [n.x, n.y]));
  for (const size of [32, 64, 128]) {
    const scene = fixture(rects, npcs, size);
    const linear = () => points.map(([x, y]) => original(scene, x, y));
    const hashed = () => points.map(([x, y]) => scene.canStand(x, y));
    assert.deepEqual(hashed(), linear());
    const linearChecks = countChecks(scene, linear, false);
    const hashChecks = countChecks(scene, hashed, true);
    const linearMs = medianTime(linear), hashMs = medianTime(hashed);
    const buildMs = medianTime(() => {
      const index = new SpatialHash(size);
      for (const q of rects) index.set(q, q.x0, q.y0, q.x1, q.y1);
    });
    const updateMs = medianTime(() => {
      for (const n of npcs) { n.x += 65; scene.syncNpcCollision(n); }
      for (const n of npcs) { n.x -= 65; scene.syncNpcCollision(n); }
    });
    assert.deepEqual(hashed(), linear());
    const reduction = 1 - hashChecks / linearChecks;
    console.log(JSON.stringify({ cellSize: size, linearChecks, hashChecks,
      reductionPct: +(100 * reduction).toFixed(2), linearMs: +linearMs.toFixed(3),
      hashMs: +hashMs.toFixed(3), speedup: hashMs > 0 ? +(linearMs / hashMs).toFixed(2) : null,
      staticBuildMs: +buildMs.toFixed(3), npcUpdateMs: +updateMs.toFixed(3) }));
    assert.ok(reduction >= 0.5); // timing is reported, never a flaky CI threshold
  }
});
