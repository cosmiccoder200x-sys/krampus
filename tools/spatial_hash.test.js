/* Tests run the real spatial index and WorldScene collision methods without Phaser rendering. */
const { test } = require('node:test');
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

function fixture(rects = [], npcs = []) {
  const scene = new WorldScene();
  scene.M = { w: 100, h: 100, grid: Array.from({ length: 100 }, () => Array(100).fill(0)) };
  scene.M.grid[1][1] = 1;
  scene.rects = rects.slice();
  scene.npcs = npcs;
  scene.staticCollision = new SpatialHash(64);
  scene.npcCollision = new SpatialHash(64);
  for (const q of rects) scene.staticCollision.set(q, q.x0, q.y0, q.x1, q.y1);
  for (const n of npcs) scene.syncNpcCollision(n);
  return scene;
}

// Original narrow phase, retained as an independent regression oracle.
function original(scene, x, y, withNpc = true, r = 4) {
  const x0 = x - r, x1 = x + r, y0 = y - 4, y1 = y;
  for (const tx of [x0, x1]) for (const ty of [y1 - 1, y0]) {
    if (scene.tileBlocked(Math.floor(tx / 32), Math.floor(ty / 32))) return false;
  }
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
  const npc = { id: 'sib', def: {}, isSib: true, x: 200, y: 200, dir: 'down',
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

test('repeatable obstacle-heavy candidate reduction benchmark', () => {
  const rects = Array.from({ length: 900 }, (_, i) => {
    const x0 = 32 + (i % 30) * 96, y0 = 32 + Math.floor(i / 30) * 96;
    return { x0, y0, x1: x0 + 16, y1: y0 + 16 };
  });
  const scene = fixture(rects);
  let indexed = 0, full = 0;
  for (let i = 0; i < 1000; i++) {
    const x = 100 + (i * 73 % 2700), y = 100 + (i * 137 % 2700);
    indexed += scene.staticCollision.query(x - 4, y - 4, x + 4, y).size;
    full += rects.length;
    assert.equal(scene.canStand(x, y, false), original(scene, x, y, false));
  }
  const reduction = 1 - indexed / full;
  console.log('Synthetic broad-phase candidates:', indexed, '/', full,
    '(' + (reduction * 100).toFixed(2) + '% reduction)');
  assert.ok(reduction >= 0.5);
});
