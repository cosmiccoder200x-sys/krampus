/* Real-time exploration. Art is drawn at its native pixel size and the camera renders it at an integer 2x zoom,
 * so every sprite shares one pixel scale. Props are y-sorted sprites with footprint colliders; actors (player, NPCs,
 * followers) can walk scripted paths, run routines, wander and face each other.                                     */
const DIRROW = { down: 0, left: 1, right: 2, up: 3 };
const DIRV = { down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, up: { x: 0, y: -1 } };
const OPPOSITE = { down: 'up', up: 'down', left: 'right', right: 'left' };
const WALK = 62, RUN = 98;

class WorldScene extends Phaser.Scene {
  constructor() { super('World'); }
  init(d) { this.opts = d || {}; }

  create() {
    const S = Game.S; if (!S) { this.scene.start('Title'); return; }
    this.ui = this.scene.get('UI'); this.ui.reset(); this.ui.setHud(true); Ctl.touchUi(true);
    this.aborted = false; this.busy = false; this.noInteractUntil = 0; this.stepTimer = 0; this.seqBuf = []; this.glows = []; this.movers = []; this.actors = {}; this.rects = []; this.propById = {}; this.hist = [];
    this.mapId = this.opts.map || S.map; S.map = this.mapId; this.M = MAPS[this.mapId](); const M = this.M;
    if (this.mapId === 'house_main') Game.setFlag('entered_house');
    this.base = baseZoom(this); this.zoom = this.base; this.zoomGoal = this.base; this.camOn = null;

    // ground
    this.tm = this.make.tilemap({ data: this.renderGrid(M), tileWidth: TS, tileHeight: TS });
    this.layer = this.tm.createLayer(0, this.tm.addTilesetImage('tileset', 'tileset', TS, TS, 0, 0), 0, 0).setDepth(-10);
    this.initCollisionIndexes();
    this.buildProps(); this.buildObjects(); if (!M.indoor) this.buildDecals();

    // actors
    let x, y, dir = 'down';
    if (this.opts.spawn) { const sp = M.spawns[this.opts.spawn]; x = px(sp.x); y = py(sp.y); dir = sp.dir || 'down'; } else { x = S.x; y = S.y; dir = S.dir || 'down'; }
    this.hero = Game.hero();
    this.player = this.makeActor('player', this.hero.sprite, x, y, dir); this.pl = this.player;
    this.hat = this.add.image(x, y, 'hat_frost').setOrigin(0.5, 1).setVisible(false);
    this.lastTile = { x: Math.floor(x / TS), y: Math.floor((y - 1) / TS) }; this.prevTile = { ...this.lastTile };
    this.spawnNpcs(); this.spawnEnemies(); this.buildLights();

    this.cx = x; this.cy = y - 10; this.applyCamera(true); this.cameras.main.setBackgroundColor('#05060c').fadeIn(350);

    // atmosphere
    if (!M.indoor) this.makeSnow();
    if (M.night) this.add.rectangle(0, 0, M.w * TS, M.h * TS, 0x141c48, 0.5).setOrigin(0).setDepth(4000);
    if (M.indoor) this.add.rectangle(0, 0, M.w * TS, M.h * TS, 0x40200a, 0.08).setOrigin(0).setDepth(4000);
    if (M.windSnow) { this.add.rectangle(0, 0, M.w * TS, M.h * TS, 0x0a1030, 0.25).setOrigin(0).setDepth(4000); this.wind = this.add.particles(M.windSnow.x, M.windSnow.y, 'flake', { x: { min: -12, max: 12 }, y: 0, lifespan: 2800, speedX: { min: -50, max: 30 }, speedY: { min: 14, max: 60 }, scale: { min: 1, max: 1.8 }, alpha: { min: 0.4, max: 0.9 }, frequency: 160 }).setDepth(3500); }
    if (M.dark) {
      this.ensureDark();
      this.lightImg = this.make.image({ key: 'light', add: false });
      this.warm = this.add.image(0, 0, 'light').setBlendMode(Phaser.BlendModes.ADD).setTint(0xff9a3c).setAlpha(0.16).setDepth(4002);
    }

    // input
    this.k = this.input.keyboard.addKeys('W,A,S,D,UP,DOWN,LEFT,RIGHT,SHIFT,E,SPACE,ENTER,ESC,I,P,TAB', false);
    this.prompt = this.add.text(0, 0, 'E', { fontFamily: FONT_UI, fontSize: '16px', fontStyle: 'bold', color: '#fff1d6', backgroundColor: '#7a2630', padding: { x: 5, y: 1 } }).setOrigin(0.5, 1).setScale(0.5).setDepth(6000).setVisible(false).setResolution(4);
    this.playerIdleSince = 0;
    this.playerIdleFx = this.add.text(0, 0, '…', { fontFamily: FONT_UI, fontSize: '13px', fontStyle: 'bold', color: '#293344', backgroundColor: '#f4ead2', padding: { x: 5, y: 2 }, stroke: '#392a2c', strokeThickness: 2 }).setOrigin(0.5, 1).setDepth(6001).setVisible(false).setResolution(4);
    this.onClosed = () => this.refreshGear(); this.onQuit = () => { this.aborted = true; this.scene.start('Title'); };
    this.onLoaded = () => { this.aborted = true; this.scene.restart({ map: Game.S.map, resume: true }); };
    document.addEventListener('krampus-menu-closed', this.onClosed); document.addEventListener('krampus-quit', this.onQuit); document.addEventListener('krampus-loaded', this.onLoaded);
    this.events.once('shutdown', () => { document.removeEventListener('krampus-menu-closed', this.onClosed); document.removeEventListener('krampus-quit', this.onQuit); document.removeEventListener('krampus-loaded', this.onLoaded); });

    this.defineEvents(); this.refreshGear(); this.grace = this.time.now + 2500;
    Music.play(M.music); Ambient.level(M.ambient || 0);
    if (!(this.opts.resume && this.opts.fromBattle)) this.ui.banner(M.name);
    this.time.delayedCall(450, () => this.runEnter());
  }

  makeSnow() {
    if (this.snow) this.snow.destroy(); const vw = this.scale.width / this.zoom + 90;
    this.snow = this.add.particles(0, 0, 'flake', { x: { min: 0, max: vw }, y: 0, lifespan: 5200, speedY: { min: 22, max: 46 }, speedX: { min: -22, max: -5 }, scale: { min: 1, max: 1.5 }, alpha: { min: 0.4, max: 0.9 }, frequency: 36 }).setDepth(3990);
  }
  ensureDark() {
    const w = Math.ceil(this.scale.width / this.base) + 6, h = Math.ceil(this.scale.height / this.base) + 6;
    if (this.dark && this.dark.width === w && this.dark.height === h) return; if (this.dark) this.dark.destroy();
    this.dark = this.add.renderTexture(0, 0, w, h).setOrigin(0).setDepth(4001);
  }

  // ------------------------------------------------------------------ building the scene
  /** small procedural ground details (stones, twigs, tufts, old footprints, ice cracks) + a faint per-tile brightness shift so
   *  large snow/ice fields no longer read as repeating wallpaper. Purely visual: nothing here touches collision. */
  makeDecalTextures() {
    if (this.textures.exists('decal_0')) return;
    const mk = (key, w, h, draw) => { const c = this.textures.createCanvas(key, w, h), x = c.getContext(); x.imageSmoothingEnabled = false; draw(x); c.refresh(); };
    const px = (x, col, a, b, w = 1, h = 1) => { x.fillStyle = col; x.fillRect(a, b, w, h); };
    mk('decal_0', 9, 6, x => { px(x, '#7f8fa8', 1, 2, 3, 2); px(x, '#a9b8cf', 1, 2, 2, 1); px(x, '#6a7890', 5, 3, 3, 2); px(x, '#9cabc2', 5, 3, 2, 1); px(x, '#dfe9f7', 0, 4, 9, 1); });     // stones
    mk('decal_1', 10, 5, x => { px(x, '#5c4638', 1, 3, 7, 1); px(x, '#5c4638', 3, 2, 1, 1); px(x, '#5c4638', 6, 1, 1, 2); px(x, '#7a6050', 2, 3, 2, 1); });                              // twig
    mk('decal_2', 8, 5, x => { px(x, '#e9f1fb', 1, 2, 6, 2); px(x, '#ffffff', 2, 1, 4, 2); px(x, '#c4d3e8', 1, 4, 6, 1); });                                                             // snow tuft
    mk('decal_3', 9, 8, x => { px(x, '#b7c7de', 1, 1, 2, 3); px(x, '#b7c7de', 5, 4, 2, 3); px(x, '#c9d7ea', 1, 4, 1, 1); px(x, '#c9d7ea', 5, 1, 1, 1); });                                 // footprints
    mk('decal_4', 8, 5, x => { px(x, '#6d7a52', 1, 3, 1, 2); px(x, '#7d8c5e', 3, 1, 1, 4); px(x, '#6d7a52', 5, 2, 1, 3); px(x, '#8a9a68', 4, 3, 1, 2); });                                 // grass peeking through
    mk('decal_ice', 16, 9, x => { px(x, '#ffffff', 1, 4, 5, 1); px(x, '#ffffff', 6, 5, 4, 1); px(x, '#ffffff', 10, 4, 5, 1); px(x, '#ffffff', 8, 3, 1, 2); px(x, '#bfe0f7', 3, 6, 3, 1); });   // ice crack
  }
  buildDecals() {
    this.makeDecalTextures(); const M = this.M, r = rng(this.mapId.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 9973), SN = new Set(SNOWS.concat([T.PATH]));
    this.decals = [];
    for (let y = 1; y < M.h - 1; y++) for (let x = 1; x < M.w - 1; x++) {
      const t = M.grid[y][x], ice = ICES.includes(t), v = r(), v2 = r(), v3 = r(), jx = r(), jy = r();
      if (!ice && !SN.has(t)) continue;
      if (v > (ice ? 0.10 : t === T.PATH ? 0.04 : 0.075)) continue;
      const cx = x * TS + 6 + jx * (TS - 12), cy = y * TS + 8 + jy * (TS - 14);
      if (!this.canStand(cx, cy + 3, false, 5) || [...this.staticCollision.query(cx - 6, cy - 6, cx + 6, cy + 6)].some(q => cx > q.x0 - 6 && cx < q.x1 + 6 && cy > q.y0 - 6 && cy < q.y1 + 6)) continue;
      const k = ice ? 'decal_ice' : t === T.PATH ? ['decal_0', 'decal_1', 'decal_3'][Math.floor(v2 * 3)] : ['decal_0', 'decal_1', 'decal_2', 'decal_2', 'decal_3', 'decal_4'][Math.floor(v2 * 6)];
      const d = this.add.image(cx, cy, k).setDepth(-9).setAlpha(ice ? 0.55 : 0.85 - v3 * 0.2); if (!ice && v3 > 0.5 && k !== 'decal_4') d.setFlipX(true); this.decals.push(d);
    }
    // faint per-tile brightness shift on snow and ice (Tile.tint needs the WebGL renderer; harmless otherwise)
    try { const shades = [0xffffff, 0xffffff, 0xffffff, 0xfafcff, 0xf6f9ff]; this.layer.forEachTile(tl => { if ((tl.index >= 0 && tl.index <= 3) || ICES.includes(M.grid[tl.y] && M.grid[tl.y][tl.x])) tl.tint = shades[Math.floor(r() * shades.length)]; }); } catch (e) {}
  }
  buildProps() {
    for (const p of this.M.props) {
      const s = this.add.image(p.x, p.y, 'p_' + p.k).setOrigin(0.5, 1).setDepth(p.below ? -5 : p.front ? p.y + 5000 : p.y); if (p.tint) s.setTint(p.tint); if (p.hidden) s.setVisible(false);
      p.spr = s; if (p.id) this.propById[p.id] = p;
      if (p.foot) { p.rect = { x0: p.x - p.foot[0] / 2, x1: p.x + p.foot[0] / 2, y0: p.y - p.foot[1], y1: p.y }; this.rects.push(p.rect); this.staticCollision.set(p.rect, p.rect.x0, p.rect.y0, p.rect.x1, p.rect.y1); }
    }
  }
  buildObjects() {
    for (const o of this.M.objects) if (o.chest && o.prop) {
      o.key = `chest:${this.mapId}:${Math.round(o.prop.x)}:${Math.round(o.prop.y)}`; if (Game.flag(o.key)) o.prop.spr.setTexture('p_' + o.prop.k + '_open');
    }
  }
  makeActor(id, sheet, x, y, dir) {
    const spr = this.add.sprite(x, y, sheet, DIRROW[dir] * 4).setOrigin(0.5, 1).setDepth(y);
    const a = { id, sheet, spr, x, y, dir, moving: false }; this.actors[id] = a; return a;
  }
  spawnNpcs() {
    this.npcs = [];
    for (const def of this.M.npcs) {
      if (def.hideIf && def.hideIf(Game)) continue;
      const x = px(def.x), y = py(def.y); let a;
      if (def.sprite === 'KING' || def.bossSprite) {
        a = { id: def.id, sheet: null, spr: this.add.sprite(x, y, def.bossSprite || 'gingerbread_king', 0).setOrigin(0.5, 1).setScale(def.scale || 1).setDepth(y), x, y, dir: 'down', moving: false, big: true };
        if (def.anim) a.spr.play(def.anim); else this.tweens.add({ targets: a.spr, scaleY: (def.scale || 1) * 1.025, duration: 1200, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' }); this.actors[def.id] = a;
      } else a = this.makeActor(def.id, def.sprite === 'SIB' ? Game.sib().sprite : def.sprite, x, y, def.dir || 'down');
      Object.assign(a, { def, hx: x, hy: y, ri: 0, wait: this.time.now + 800 + Math.random() * 2500, target: null, talking: false, follow: !!def.follow, isSib: def.sprite === 'SIB' });
      a.qm = this.add.text(x, y - 52, '', { fontFamily: FONT_UI, fontSize: '20px', fontStyle: 'bold', color: '#ffd24a', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5, 1).setDepth(4500).setVisible(false);
      a.idleSince = 0; a.idleEmote = ['…', '♪', '❄'][Math.floor(Math.random() * 3)];
      a.idleFx = this.add.text(x, y - 58, '…', { fontFamily: FONT_UI, fontSize: '13px', fontStyle: 'bold', color: '#293344', backgroundColor: '#f4ead2', padding: { x: 5, y: 2 }, stroke: '#392a2c', strokeThickness: 2 }).setOrigin(0.5, 1).setDepth(4501).setVisible(false).setResolution(4);
      this.npcs.push(a); this.syncNpcCollision(a);
    }
    this.markT = 0;
  }
  /** "!" over NPCs who can give a side quest, "?" when one is ready to hand in */
  updateMarkers() {
    for (const a of this.npcs) {
      if (!a.qm) continue; let mark = '';
      for (const id of Object.keys(SIDE)) { const q = SIDE[id]; if (q.npc !== a.def.id || this.mapId !== (q.map || this.mapId) ) continue;
        if (Game.flag('sq_' + id + '_done')) continue;
        if (Game.flag('sq_' + id)) { if (Game.sideReady(id)) { mark = '?'; break; } } else if (q.avail && q.avail(Game)) mark = mark || '!'; }
      if (mark !== '?' && STORY_TALK[a.def.id] && STORY_TALK[a.def.id](Game)) mark = '◆';                       // main story: talk to this person next
      a.qm.setText(mark).setColor(mark === '?' ? '#8be28b' : mark === '◆' ? '#7fd8ff' : '#ffd24a').setVisible(!!mark && !a.talking && !Game.uiOpen).setPosition(a.spr.x, a.spr.y - a.spr.displayHeight - 4 + Math.sin(this.time.now / 260) * 2);
    }
  }
  spawnEnemies() {
    this.foes = [];
    for (const e of this.M.enemies) {
      if (Game.S.defeated[`${this.mapId}:${e.id}`]) continue;
      const key = ENEMIES[e.t].world, x = px(e.x), y = py(e.y), spr = this.add.sprite(x, y, key).setOrigin(0.5, 1).setDepth(y).play(key + '_idle');
      this.foes.push({ e, sprite: spr, x, y, hx: x, hy: y, vx: 0, vy: 0, next: 0 });
    }
  }
  buildLights() {
    const night = this.M.night || this.M.dark, add = (x, y, scale, tint, alpha, flicker) => {
      const g = this.add.image(x, y, 'light').setBlendMode(Phaser.BlendModes.ADD).setTint(tint).setScale(scale).setAlpha(alpha).setDepth(4002); this.glows.push(g);
      if (flicker) this.tweens.add({ targets: g, alpha: alpha * 0.6, duration: 200 + Math.random() * 300, yoyo: true, repeat: -1 });
    };
    this.addGlow = add; for (const g of this.M.glows || []) add(g.x, g.y, 0.7, 0xffc060, 0.6, true);
    for (const p of this.M.props) {
      if (p.k.startsWith('lamp_') && night) add(p.x, p.y - p.h + 14, 0.9, 0xffc060, 0.6, true);
      if (p.k === 'lantern_hang' && night) add(p.x, p.y - p.h + 22, 0.55, 0xffc060, 0.55, true);
      if ((p.k === 'fireplace' || p.k === 'oven') && !this.M.dark) add(p.x, p.y - 18, 1.1, 0xff8a30, 0.55, true);
      if (p.k === 'bonfire') add(p.x, p.y - 16, 1.2, 0xff8a30, 0.6, true);
      if (p.k === 'candle_stand' || p.k.startsWith('candle_')) add(p.x, p.y - 22, 0.5, 0xffc060, 0.5, true);
      if (p.k.startsWith('window_lit') && (this.M.night || this.M.indoor) && !p.dark) add(p.x, p.y - p.h * 0.5, 0.8, 0xffb050, 0.38, false);
      if (p.k === 'cabin' && this.M.night) add(p.x - 2, p.y - 30, 0.55, 0xffb050, 0.5, false);
    }
  }
  refreshGear() {
    const id = Game.S.equip.hat, it = id && ITEMS[id];
    if (it) {
      const key = 'hat_' + it.hat;
      this.hat.setTexture(key).setOrigin(0.5, 1).setVisible(true);
      // Most hat sprites were authored at 14×12 and looked undersized beside 32×44 actors.
      // Enlarge them slightly without smoothing; Glop's wider halo already has its own proportions.
      const src = this.textures.get(key).getSourceImage();
      const factor = it.hat === 'glop' ? 1.08 : 1.22;
      this.hat.setDisplaySize(Math.round(src.width * factor), Math.round(src.height * factor));
      this.hat.setDepth(this.player.y + 0.5);
    } else this.hat.setVisible(false);
    this.ui.refreshObjective(); this.ui.cache_ = '';
  }

  // ------------------------------------------------------------------ collision
  /** visual-only grid: trail tiles become one of 16 edge variants (tileset row 1, index 16+mask) depending on which sides touch snow */
  renderGrid(M) {
    const snowish = t => SNOWS.includes(t) || t === T.HOOF, g = M.grid.map(r => r.slice());
    const FL = [T.FLOOR, T.FLOOR_DARK, T.FLOOR_ATTIC];
    for (let y = 0; y < M.h; y++) for (let x = 0; x < M.w; x++) {
      if (M.grid[y][x] === T.HOOF) {                        // hoofprint inside a building: snow splatter on the planks instead of a snow tile
        for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, -1]]) { const i = FL.indexOf((M.grid[y + dy] || [])[x + dx]); if (i >= 0) { g[y][x] = 32 + i; break; } }
        continue;
      }
      const isIce = ICES.includes(M.grid[y][x]); if (M.grid[y][x] !== T.PATH && !isIce) continue;
      const at = (a, b) => (a < 0 || b < 0 || a >= M.w || b >= M.h) ? false : snowish(M.grid[b][a]);
      if (isIce) { const mk = (at(x, y - 1) ? 1 : 0) + (at(x + 1, y) ? 2 : 0) + (at(x, y + 1) ? 4 : 0) + (at(x - 1, y) ? 8 : 0); if (mk) g[y][x] = 48 + mk; continue; }
      g[y][x] = 16 + (at(x, y - 1) ? 1 : 0) + (at(x + 1, y) ? 2 : 0) + (at(x, y + 1) ? 4 : 0) + (at(x - 1, y) ? 8 : 0);
    }
    return g;
  }
  tileBlocked(tx, ty) { const M = this.M; return tx < 0 || ty < 0 || tx >= M.w || ty >= M.h || BLOCKING.has(M.grid[ty][tx]); }
  // A fresh index belongs to each map instance, including scene restarts.
  initCollisionIndexes(cellSize = TS * 2) {
    const statics = new SpatialHash(cellSize), npcs = new SpatialHash(cellSize);
    this.staticCollision = statics;
    this.npcCollision = npcs;
    this.events.once('shutdown', () => { statics.clear(); npcs.clear(); });
  }

  // NPC footprints use the original centre-based rule, not the player's radius.
  syncNpcCollision(n) {
    if (!n.def) return;
    if (n.follow) { this.npcCollision.remove(n); return; }
    const half = n.big ? 24 : 9;
    this.npcCollision.set(n, n.x - half, n.y - 5, n.x + half, n.y + 5);
  }
  removeCollider(rect) {
    const i = this.rects.indexOf(rect);
    if (i < 0) return;
    this.rects.splice(i, 1);
    this.staticCollision.remove(rect);
  }
  canStand(x, y, withNpc = true, r = 4) {
    const x0 = x - r, x1 = x + r, y0 = y - 4, y1 = y;
    if (this.tileBlocked(Math.floor(x0 / TS), Math.floor((y1 - 1) / TS)) || this.tileBlocked(Math.floor(x1 / TS), Math.floor((y1 - 1) / TS)) ||
        this.tileBlocked(Math.floor(x0 / TS), Math.floor(y0 / TS)) || this.tileBlocked(Math.floor(x1 / TS), Math.floor(y0 / TS))) return false;
    for (const q of this.staticCollision.query(x0, y0, x1, y1)) if (x1 > q.x0 && x0 < q.x1 && y1 > q.y0 && y0 < q.y1) return false;
    if (withNpc) for (const n of this.npcCollision.query(x, y, x, y)) if (n.def && !n.follow && Math.abs(x - n.x) < (n.big ? 24 : 9) && Math.abs(y - n.y) < 5) return false;
    return true;
  }

  // ------------------------------------------------------------------ actors
  face(a, dir) { a.dir = dir; if (a.sheet && !a.moving) a.spr.setFrame(DIRROW[dir] * 4); }
  setMoving(a, dir, moving) {
    a.dir = dir; if (!a.sheet) return;
    if (moving) { a.spr.anims.play(`${a.sheet}_walk_${dir}`, true); a.moving = true; }
    else { if (a.moving || a.spr.anims.isPlaying) a.spr.anims.stop(); a.moving = false; a.spr.setFrame(DIRROW[dir] * 4); }
  }
  /** move actor straight toward (tx,ty); returns true when arrived */
  stepToward(a, tx, ty, speed, dt, collide) {
    const dx = tx - a.x, dy = ty - a.y, d = Math.hypot(dx, dy);
    if (d < 1.5) { this.setMoving(a, a.dir, false); return true; }
    const s = Math.min(d, speed * dt), nx = a.x + dx / d * s, ny = a.y + dy / d * s;
    if (collide && !this.canStand(nx, ny, false, 4)) { this.setMoving(a, a.dir, false); return 'blocked'; }
    a.x = nx; a.y = ny; this.syncNpcCollision(a); this.setMoving(a, Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down'), true); if (!a.sheet && Math.abs(dx) > 1) a.spr.setFlipX(dx < 0);
    a.spr.setPosition(a.x, a.y).setDepth(a.y); return false;
  }
  getActor(id) {
    if (id === 'player') return this.player; if (this.actors[id]) return this.actors[id];
    if (id === 'sib') return this.npcs.find(n => n.isSib); return null;
  }
  /** scripted walk along tile waypoints; resolves on arrival */
  walkPath(a, path, speed = 46) { return new Promise(res => this.movers.push({ a, path: path.map(([tx, ty]) => ({ x: px(tx), y: py(ty) })), speed, res })); }
  updateMovers(dt) {
    for (let i = this.movers.length - 1; i >= 0; i--) {
      const m = this.movers[i], p = m.path[0]; if (!p) { this.setMoving(m.a, m.a.dir, false); m.res(); this.movers.splice(i, 1); continue; }
      if (this.stepToward(m.a, p.x, p.y, m.speed, dt, false) === true) m.path.shift();
      if (m.a === this.player) this.afterPlayerMove();
    }
  }
  /** autonomous life: routines, wandering, followers */
  updateNpcs(time, dt) {
    const pl = this.player;
    for (const n of this.npcs) {
      if (!n.def || !n.sheet || this.movers.some(m => m.a === n)) continue;
      const idleNow = !n.follow && !n.talking && !this.busy && !n.target && !n.moving;
      if (idleNow) {
        if (!n.idleSince) n.idleSince = time;
        const idleFor = time - n.idleSince;
        const questMark = n.qm && n.qm.visible;
        if (idleFor > 5200 && !questMark) n.idleFx.setText(idleFor > 17000 ? 'Zz' : n.idleEmote).setPosition(n.x, n.y - (n.big ? 94 : 54) + Math.sin(time / 420) * 2).setVisible(true);
        else n.idleFx.setVisible(false);
      } else { n.idleSince = 0; n.idleFx.setVisible(false); }
      if (n.follow) {                                          // trail the player
        const d = Math.hypot(pl.x - n.x, pl.y - n.y);
        if (d > 24) { let tgt = null; for (let i = this.hist.length - 1; i >= 0; i--) { const h = this.hist[i]; if (Math.hypot(pl.x - h.x, pl.y - h.y) >= 20) { tgt = h; break; } } tgt = tgt || pl; this.stepToward(n, tgt.x, tgt.y, 78, dt, false); n.spr.setDepth(n.y); }
        else { this.setMoving(n, pl.x < n.x ? 'left' : 'right', false); if (Math.abs(pl.y - n.y) > Math.abs(pl.x - n.x)) this.face(n, pl.y < n.y ? 'up' : 'down'); }
        continue;
      }
      if (this.busy || n.talking) { if (n.moving) this.setMoving(n, n.dir, false); continue; }
      if (n.target) {
        if (Math.hypot(pl.x - n.x, pl.y - n.y) < 16) { this.setMoving(n, n.dir, false); continue; }
        const r = this.stepToward(n, n.target.x, n.target.y, 21, dt, true);
        if (r) { n.target = null; n.wait = time + (n.pause || 2500); if (n.face) this.face(n, n.face); }
      } else if (time > n.wait) {
        const rt = n.def.routine;
        if (rt) { n.ri = (n.ri + 1) % rt.length; const w = rt[n.ri]; n.target = { x: px(w[0]), y: py(w[1]) }; n.pause = w[2]; n.face = w[3]; }
        else if (n.def.wander) { const R = n.def.wander * TS; n.target = { x: n.hx + (Math.random() - 0.5) * 2 * R, y: n.hy + (Math.random() - 0.5) * 2 * R }; n.pause = 2000 + Math.random() * 3500; n.face = null; if (Math.random() < 0.4) { n.target = null; n.wait = time + 1500; this.face(n, ['down', 'left', 'right', 'up'][Math.floor(Math.random() * 4)]); } }
        else n.wait = time + 4000;
      }
    }
  }

  // ------------------------------------------------------------------ camera
  clampCam(cx, cy) {
    const vw = this.scale.width / this.zoom, vh = this.scale.height / this.zoom, mw = this.M.w * TS, mh = this.M.h * TS;
    return [mw <= vw ? mw / 2 : Phaser.Math.Clamp(cx, vw / 2, mw - vw / 2), mh <= vh ? mh / 2 : Phaser.Math.Clamp(cy, vh / 2, mh - vh / 2)];
  }
  applyCamera(snap, dt = 16) {
    const cw = this.scale.width, ch = this.scale.height, nb = baseZoom(this);
    if (nb !== this.base) { const r = this.zoomGoal / this.base; this.base = nb; this.zoom = nb; this.zoomGoal = Math.max(1, Math.round(nb * r)); if (this.snow) this.makeSnow(); if (this.dark) this.ensureDark(); }
    const t = this.camOn ? (Array.isArray(this.camOn) ? { x: px(this.camOn[0]), y: py(this.camOn[1]) } : this.camOn) : this.player;
    this.zoom += (this.zoomGoal - this.zoom) * Math.min(1, dt / 220); if (Math.abs(this.zoomGoal - this.zoom) < 0.01) this.zoom = this.zoomGoal;
    // Keep the towering Krampus fully above the dialogue-frame ornament during his reveal.
    // The UI scene is a fixed overlay, so the camera deliberately frames this boss higher.
    // The dialogue frame covers the bottom ~third of the screen, so while it is open the camera frames the subject higher.
    const boxUp = this.ui && this.ui.box && this.ui.box.visible && !Game.uiOpen ? 1 : 0;
    this.liftK = (this.liftK || 0) + (boxUp - (this.liftK || 0)) * Math.min(1, dt / 180);
    const subjectLift = Math.max(this.camOn && this.camOn.id === 'krampus' ? 58 : 0, this.liftK * (ch * 0.14) / this.zoom);
    const [tx, ty] = this.clampCam(t.x, t.y - 10 + subjectLift), k = snap ? 1 : Math.min(1, dt / 130);
    this.cx += (tx - this.cx) * k; this.cy += (ty - this.cy) * k;
    const [cx, cy] = this.clampCam(this.cx, this.cy); this.vx = cx - cw / this.zoom / 2; this.vy = cy - ch / this.zoom / 2;
    const cam = this.cameras.main; cam.setZoom(this.zoom); cam.setScroll(Math.round(cx - cw / 2), Math.round(cy - ch / 2));
  }

  // ------------------------------------------------------------------ update
  update(time, delta) {
    if (this.aborted || !this.sys.isActive() || !this.k) return;
    const devRate = DevTools.factor(), dt = (delta / 1000) * devRate, k = this.k, J = Phaser.Input.Keyboard.JustDown;
    const interact = J(k.E) | J(k.SPACE) | J(k.ENTER), menuKey = J(k.ESC) | J(k.I) | J(k.TAB), phoneKey = J(k.P);
    Game.S.playtime += dt;
    this.updateMovers(dt); this.updateNpcs(time, dt); this.syncHat(); this.updateMarkers();
    if (this.carry) { const c = this.carry, fx = c.by.spr.flipX ? -9 : 9; c.a.x = c.by.x + fx; c.a.y = c.by.y - 2; this.syncNpcCollision(c.a); c.a.spr.setPosition(c.a.x, c.by.y - 24).setAngle(c.by.spr.flipX ? -80 : 80).setDepth(c.by.y + 1); }
    this.applyCamera(false, delta * devRate);
    if (this.snow) this.snow.setPosition(this.vx - 40, this.vy - 6);
    if (this.dark) this.drawDark(time);
    const pl = this.player;
    if (this.busy || Game.uiOpen) { if (!this.movers.some(m => m.a === pl)) this.setMoving(pl, pl.dir, false); this.prompt.setVisible(false); this.playerIdleFx.setVisible(false); this.playerIdleSince = 0; return; }
    const justClosed = performance.now() - (Menu.closedAt || 0) < 250;     // the Esc that closed a menu must not re-open it
    if (menuKey && !justClosed) { Menu.open('items'); return; } if (phoneKey && !justClosed) { Menu.open('phone'); return; }

    const vx = (k.RIGHT.isDown || k.D.isDown ? 1 : 0) - (k.LEFT.isDown || k.A.isDown ? 1 : 0), vy = (k.DOWN.isDown || k.S.isDown ? 1 : 0) - (k.UP.isDown || k.W.isDown ? 1 : 0);
    if (vx || vy) {
      const len = Math.hypot(vx, vy);
      const creative = DevTools.creative;
      const baseSpeed = creative ? 240 : (k.SHIFT.isDown ? RUN : WALK);
      const sp = baseSpeed * dt, nx = pl.x + vx / len * sp, ny = pl.y + vy / len * sp;
      // Creative mode is developer-only free flight: ignore map collision while preserving normal map transitions.
      if (creative || this.canStand(nx, pl.y)) pl.x = nx;
      if (creative || this.canStand(pl.x, ny)) pl.y = ny;
      this.setMoving(pl, Math.abs(vx) >= Math.abs(vy) ? (vx < 0 ? 'left' : 'right') : (vy < 0 ? 'up' : 'down'), true);
      pl.spr.setPosition(pl.x, pl.y).setDepth(pl.y);
      this.stepTimer -= delta * devRate; if (this.stepTimer <= 0) { if (!this.M.indoor) Sfx.step(); this.stepTimer = k.SHIFT.isDown ? 230 : 330; }
      this.afterPlayerMove();
      this.playerIdleSince = 0; this.playerIdleFx.setVisible(false);
    } else {
      this.setMoving(pl, pl.dir, false);
      if (!this.playerIdleSince) this.playerIdleSince = time;
      const idleFor = time - this.playerIdleSince;
      if (idleFor > 6800) this.playerIdleFx.setText(idleFor > 19000 ? 'Zz' : '…').setPosition(pl.x, pl.y - 57 + Math.sin(time / 420) * 2).setVisible(true);
      else this.playerIdleFx.setVisible(false);
    }
    this.checkTile(); this.checkExits(); this.updateFoes(time, dt);
    const tgt = this.findTarget();
    if (tgt && !this.busy) { const key = Ctl.touchOn ? 'A' : 'E', lbl = key + (tgt.type === 'npc' ? '  Talk' : '  Examine'); if (this.prompt.text !== lbl) this.prompt.setText(lbl); this.prompt.setVisible(true).setPosition(tgt.x, tgt.y); if (interact && time > this.noInteractUntil) this.interact(tgt); } else this.prompt.setVisible(false);
  }
  afterPlayerMove() {
    const p = this.player; Game.S.x = p.x; Game.S.y = p.y; Game.S.dir = p.dir;
    const l = this.hist[this.hist.length - 1]; if (!l || Math.hypot(l.x - p.x, l.y - p.y) > 3) { this.hist.push({ x: p.x, y: p.y }); if (this.hist.length > 40) this.hist.shift(); }
  }
  syncHat() {
    if (!this.hat.visible) return;
    const p = this.player, f = p.spr.frame.name, bob = (f % 4 === 2) ? -1 : 0;
    // Hats sit on the crown rather than over the forehead. Side-facing frames shift
    // by one pixel to follow the visible head silhouette; the back view stays centered.
    const offset = p.dir === 'left' ? -1 : p.dir === 'right' ? 1 : 0;
    const crownY = p.dir === 'up' ? 40 : 39;
    this.hat.setPosition(Math.round(p.x + offset), Math.round(p.y - crownY + bob)).setDepth(p.y + 0.6);
  }
  drawDark(time) {
    this.ensureDark(); if (!this.dark || !this.dark.scene || !this.dark.camera) return;
    const p = this.player, r = Game.stats().lightRadius * 0.62 * (1 + Math.sin(time / 170) * 0.015 + Math.sin(time / 53) * 0.01);
    this.dark.setPosition(this.vx, this.vy); this.dark.fill(0x04060e, 0.95); this.lightImg.setScale(r * 2 / 256); this.dark.erase(this.lightImg, p.x - this.vx, p.y - 18 - this.vy);
    this.warm.setPosition(p.x, p.y - 18).setScale(r * 1.1 / 128);
  }

  // ------------------------------------------------------------------ triggers
  checkTile() {
    const p = this.player, tx = Math.floor(p.x / TS), ty = Math.floor((p.y - 1) / TS), lt = this.lastTile;
    if (tx === lt.x && ty === lt.y) return;
    const d = tx > lt.x ? 'right' : tx < lt.x ? 'left' : ty > lt.y ? 'down' : 'up'; this.prevTile = { ...lt }; this.lastTile = { x: tx, y: ty };
    const inR = r => tx >= r.x && tx < r.x + r.w && ty >= r.y && ty < r.y + r.h;
    for (const z of this.M.seqZones) {
      if (inR(z)) { this.seqBuf.push(d); if (this.seqBuf.length > z.seq.length) this.seqBuf.shift(); if (!Game.flag(z.flag) && this.seqBuf.join() === z.seq.join()) { Game.setFlag(z.flag); this.runScript(z.script); return; } } else this.seqBuf = [];
    }
    for (const z of this.M.zones) if (inR(z) && !Game.flag(z.flag) && (!z.cond || z.cond(Game))) { this.runScript(z.script); return; }
  }
  checkExits() {
    const p = this.player;
    for (const ex of this.M.exits) if (p.x > ex.r[0] && p.x < ex.r[2] && p.y > ex.r[1] && p.y < ex.r[3] + 4) { this.useExit(ex); return; }
  }
  async useExit(ex) {
    if (this.busy) return;
    if (ex.lock && !Game.flag(ex.lock.flag)) {
      if (Game.has(ex.lock.item)) { Sfx.unlock(); await this.runScript(ex.lock.unlock); if (!Game.flag(ex.lock.flag)) return; }
      else { await this.runScript(ex.lock.script); if (!this.aborted) { this.player.y += 14; this.player.spr.y = this.player.y; } return; }
    }
    this.leaveTo(ex.to, ex.spawn);
  }
  leaveTo(map, spawn) {
    if (this.busy) return; this.busy = true; this.aborted = true; Sfx.door(); this.cameras.main.fadeOut(260);
    this.time.delayedCall(280, () => this.scene.start('World', { map, spawn }));
  }

  // ------------------------------------------------------------------ interaction
  findTarget() {
    const p = this.player, f = DIRV[p.dir]; let best = null, bd = 1e9;
    for (const n of this.npcs) {
      if (n.follow && false) continue;
      const dx = n.x - p.x, dy = n.y - p.y, d = Math.hypot(dx, dy), dot = dx * f.x + dy * f.y;
      if (d < (DevTools.creative ? (n.big ? 150 : 100) : (n.big ? 46 : 27)) && (dot > 0 || d < 13) && d < bd) { bd = d; best = { type: 'npc', npc: n, x: n.x, y: n.y - (n.big ? 90 : 42) }; }
    }
    if (best) return best;
    for (const reach of (DevTools.creative ? [6, 12, 18, 30, 45, 60, 80] : [6, 12, 18])) {
      const qx = p.x + f.x * reach, qy = p.y - 5 + f.y * reach;
      for (const o of this.M.objects) if (qx > o.r[0] && qx < o.r[2] && qy > o.r[1] && qy < o.r[3]) return { type: 'obj', obj: o, x: (o.r[0] + o.r[2]) / 2, y: o.r[1] - 2 };
    }
    return null;
  }
  interact(t) {
    if (t.type === 'npc') { const n = t.npc; n.talking = true; this.setMoving(n, n.dir, false); if (n.sheet) this.face(n, OPPOSITE[this.player.dir]); this.runScript(n.def.script).then(() => { n.talking = false; n.wait = this.time.now + 1500; }); }
    else if (t.obj.chest) this.openChest(t.obj); else this.runScript(t.obj.script);
  }
  openChest(o) {
    if (Game.flag(o.key)) { this.runScript([N('The chest is empty.')]); return; }
    const items = Object.entries(o.chest.items || {});
    if (items.some(([id]) => !Game.canAdd(id))) { this.runScript([N('Your backpack is too full to take what is inside. (Use or drop something first.)')]); return; }
    Game.setFlag(o.key); o.prop.spr.setTexture('p_' + o.prop.k + '_open'); Sfx.chest();
    const steps = [{ sfx: 'door' }, N('You open the chest.')]; items.forEach(([id, n]) => steps.push({ give: id, n })); if (o.chest.coins) steps.push({ coins: o.chest.coins });
    this.runScript(steps);
  }
  async runScript(sc) {
    if (this.busy) return; const steps = typeof sc === 'string' ? SCRIPTS[sc] : sc; if (!steps) { console.warn('missing script', sc); return; }
    this.busy = true; this.prompt.setVisible(false);
    await this.ui.run(steps, this);
    if (this.aborted) return;
    this.busy = false; this.noInteractUntil = this.time.now + 350; this.camOn = null; this.zoomGoal = this.base; this.refreshGear(); this.ui.refreshObjective();
  }
  async runEnter() {
    for (const e of this.M.enter) {
      if (this.aborted) return; if (!e.cond(Game)) continue;
      if (e.flag) Game.setFlag(e.flag); if (e.clear) Game.setFlag(e.clear, false);
      while (this.busy) await new Promise(r => setTimeout(r, 100));
      await this.runScript(e.script);
    }
  }
  fade(dir) { return new Promise(r => { if (dir === 'out') this.cameras.main.fadeOut(450); else this.cameras.main.fadeIn(450); this.time.delayedCall(500, r); }); }
  wait(ms) { return new Promise(r => this.time.delayedCall(ms, r)); }

  // ------------------------------------------------------------------ enemies
  updateFoes(time, dt) {
    const p = this.player;
    for (const f of this.foes) {
      const dx = p.x - f.x, dy = p.y - f.y, dist = Math.hypot(dx, dy), chase = this.M.dark && dist < 90 && time > this.grace;
      if (chase) { f.vx = dx / dist * 32; f.vy = dy / dist * 32; }
      else if (time > f.next) { f.next = time + 900 + Math.random() * 1600; const a = Math.random() * 6.28, still = Math.random() < 0.4; f.vx = still ? 0 : Math.cos(a) * 12; f.vy = still ? 0 : Math.sin(a) * 12; if (Math.hypot(f.x - f.hx, f.y - f.hy) > 56) { f.vx = (f.hx - f.x) * 0.3; f.vy = (f.hy - f.y) * 0.3; } }
      const nx = f.x + f.vx * dt, ny = f.y + f.vy * dt;
      if (this.canStand(nx, f.y, false, 4)) f.x = nx; else f.vx = -f.vx; if (this.canStand(f.x, ny, false, 4)) f.y = ny; else f.vy = -f.vy;
      f.sprite.setPosition(f.x, f.y).setDepth(f.y); if (f.vx) f.sprite.setFlipX(f.vx < 0);
      if (dist < 12 && time > this.grace && !this.busy && !Game.uiOpen) { this.startBattle({ id: `${this.mapId}:${f.e.id}`, enemies: Array(f.e.count || 1).fill(f.e.t), bg: 'forest' }); return; }
    }
  }
  startBattle(enc) {
    if (this.aborted) return; this.aborted = true; this.busy = true; this.ui.reset(); this.ui.setHud(false);
    Game.S.x = this.player.x; Game.S.y = this.player.y; Sfx.hit();
    this.cameras.main.flash(250, 255, 255, 255); this.cameras.main.shake(350, 0.01);
    this.time.delayedCall(380, () => this.cameras.main.fadeOut(300, 0, 0, 0));
    this.time.delayedCall(700, () => this.scene.start('Battle', { enc, ret: { map: this.mapId } }));
  }

  /** a drift of snow that grows in where the wind brings it */
  spill(key, x, y, delay = 0) {
    const s = this.add.image(x, y, 'p_' + key).setOrigin(0.5, 1).setDepth(y - 0.5).setScale(0.05).setAlpha(0); this.tweens.add({ targets: s, scale: 1, alpha: 1, duration: 900, delay, ease: 'Sine.easeOut' }); return s;
  }

  // ------------------------------------------------------------------ story events ({ev:'name',args})
  defineEvents() {
    const A = id => { const a = this.getActor(id); if (!a) console.warn('no actor', id); return a; };
    this.ev = {
      openShop: async () => { await Menu.shop(['honey_cookie', 'hot_cocoa', 'lamp_oil', 'cane_hook', 'poker', 'axe', 'brass_lantern', 'santa_hat', 'earmuffs', 'top_hat']); },
      openSave: async () => { Game.canSave = true; Menu.open('save'); await Menu.wait(); Game.canSave = false; },
      restore: async () => { const st = Game.stats(); Game.S.hp = st.maxHp; Game.S.mp = st.maxMp; Sfx.heal(); },
      equipLantern: async () => { Game.equip('old_lantern'); },
      xp: async a => { const lv = Game.addXp(a.n); this.ui.toast(`+${a.n} XP`); lv.forEach(m => this.ui.toast(m)); },
      glow: async a => { const p = this.propById[a.id]; if (p && this.addGlow) this.addGlow(p.x, p.y - 30, 0.7, 0xffc060, 0.6, true); },
      takeProp: async a => { const p = this.propById[a.id]; if (!p) return; if (p.spr) this.tweens.add({ targets: p.spr, alpha: 0, y: p.y - 10, duration: 350, onComplete: () => p.spr.destroy() }); if (p.rect) this.removeCollider(p.rect); this.M.objects = this.M.objects.filter(o => o.prop !== p); },
      goto: async a => { this.aborted = true; this.ui.reset(); this.cameras.main.fadeOut(350); await this.wait(380); this.scene.start('World', { map: a.map, spawn: a.spawn }); await new Promise(() => {}); },
      // --- staging
      walk: async a => { const act = A(a.who); if (!act) return; let path = a.path; if (a.near === 'player') path = [[Math.floor(this.player.x / TS) + 1, Math.floor((this.player.y - 1) / TS)]]; await this.walkPath(act, path, a.speed || (a.who === 'player' ? 58 : 46)); },
      walkTogether: async a => { await Promise.all([this.ev.walk({ who: 'player', path: a.path, speed: a.speed }), this.ev.walk({ who: 'sib', path: a.path.map(([x, y]) => [x + (a.off || 1), y]), speed: a.speed })]); },
      face: async a => { const act = A(a.who); if (act) this.face(act, a.dir); },
      place: async a => { const act = A(a.who); if (!act) return; act.x = px(a.to[0]); act.y = py(a.to[1]); this.syncNpcCollision(act); act.spr.setPosition(act.x, act.y).setDepth(act.y); if (a.dir) this.face(act, a.dir); if (act === this.player) { this.hist = []; this.cx = act.x; this.cy = act.y; } },
      cam: async a => { this.camOn = a.on === 'player' ? null : a.on === 'sib' ? this.getActor('sib') : (typeof a.on === 'string' ? (this.getActor(a.on) || (this.M.anchors[a.on] ? this.M.anchors[a.on] : null)) : a.on); if (a.zoom) this.zoomGoal = Math.max(1, Math.round(this.base * a.zoom / 2)); await this.wait(a.ms || 600); },
      prop: async a => { const p = this.propById[a.id]; if (!p) return; p.spr.setVisible(!!a.show); if (a.tint) p.spr.setTint(a.tint); else p.spr.clearTint(); },
      follow: async a => { const n = A('sib'); if (n) { n.follow = !!a.on; this.syncNpcCollision(n); } },
      sfxAt: async a => { Sfx[a.name] && Sfx[a.name](); },
      caption: async a => { await this.ui.caption(a.text, a.ms || 2200); },
      // --- plot
      openGate: async () => {
        Sfx.creak(); this.cameras.main.shake(500, 0.004); const g = this.propById.gate;
        if (g) { g.spr.destroy(); this.removeCollider(g.rect); } await this.wait(700);
      },
      // ---- the abduction, staged in the top-down world
      sleep: async () => {
        await this.fade('out'); this.player.spr.setVisible(false); this.hat.setVisible(false);
        const [bx, by] = this.M.anchors.bed_hero; this.player.x = px(bx + 1); this.player.y = py(by); this.player.spr.setPosition(this.player.x, this.player.y); this.face(this.player, 'down');
        const s = this.getActor('sib'); if (s) s.spr.setVisible(false);
        this.zzz = [this.M.anchors.bed_hero, this.M.anchors.bed_sib].map(([x, y]) => { const t = this.add.text(px(x) - 4, py(y) - 34, 'z Z', { fontFamily: FONT_STORY, fontStyle: 'italic', fontSize: '12px', color: '#cfd8ff' }).setDepth(3600).setResolution(4); this.tweens.add({ targets: t, y: t.y - 10, alpha: 0.2, duration: 1600, yoyo: true, repeat: -1 }); return t; });
        await this.fade('in');
      },
      dimRoom: async a => {
        this.nightDim = this.add.rectangle(0, 0, this.M.w * TS, this.M.h * TS, 0x080c2a, 1).setOrigin(0).setDepth(4000).setAlpha(0); this.tweens.add({ targets: this.nightDim, alpha: a.alpha, duration: 1400 });
        this.glows.forEach(g => this.tweens.add({ targets: g, alpha: g.alpha * 0.35, duration: 1400 })); Music.play('night'); await this.wait(1200);
      },
      windowBurst: async () => {
        const wp = this.propById.win_burst; Sfx.gust(); Sfx.hit(); this.cameras.main.shake(600, 0.012); this.cameras.main.flash(260, 190, 215, 255); wp.spr.setTexture('p_window_dark'); wp.dark = true;
        this.wind = this.add.particles(wp.x, wp.y - 24, 'flake', { x: { min: -16, max: 16 }, y: 0, lifespan: 2800, speedX: { min: -80, max: 50 }, speedY: { min: 20, max: 120 }, scale: { min: 1, max: 2.4 }, alpha: { min: 0.5, max: 1 }, frequency: 14 }).setDepth(3500);
        [['snow_pile_a', -10, 40, 0], ['snow_pile_b', 24, 62, 350], ['snow_pile_a', -42, 78, 700], ['snow_pile_b', 10, 96, 1050], ['snow_pile_a', 36, 110, 1400]].forEach(([k, dx, dy, d]) => this.spill(k, wp.x + dx, wp.y + dy, d));
        await this.wait(1800);
      },
      doorBlast: async () => {
        Sfx.door(); Sfx.gust(); this.cameras.main.shake(500, 0.01); const x = px(10) - 16, y = py(13);
        const f = this.add.rectangle(x - 34, y - 16, 68, 70, 0xcfe0ff, 0.8).setOrigin(0).setDepth(y - 1); this.tweens.add({ targets: f, alpha: 0.25, duration: 1500 }); this.doorGlow = f;
        this.add.particles(x, y - 8, 'flake', { x: { min: -30, max: 30 }, y: 0, lifespan: 2400, speedX: { min: -50, max: 50 }, speedY: { min: -90, max: -20 }, scale: { min: 1, max: 2.2 }, alpha: { min: 0.5, max: 1 }, frequency: 16, duration: 3500 }).setDepth(3500);
        [['snow_pile_a', -26, -12, 0], ['snow_pile_b', 22, -2, 300], ['snow_pile_a', 0, -40, 700]].forEach(([k, dx, dy, d]) => this.spill(k, x + dx, y + dy, d)); await this.wait(900);
      },
      spawnKrampus: async () => {
        const x = px(10) - 16, y = py(14), spr = this.add.sprite(x, y, 'krampus_world', 0).setOrigin(0.5, 1).setScale(1.3).play('krampus_world_idle').setDepth(y);
        const eyes = this.add.image(x, y - 56, 'light').setBlendMode(Phaser.BlendModes.ADD).setTint(0xff2010).setScale(0.18).setAlpha(0.9).setDepth(3600); this.tweens.add({ targets: eyes, alpha: 0.4, duration: 700, yoyo: true, repeat: -1 });
        this.kr = { id: 'krampus', sheet: null, spr, x, y, dir: 'up', moving: false, big: true, eyes }; this.actors.krampus = this.kr;
        this.krTick = this.time.addEvent({ delay: 520, loop: true, callback: () => { if (this.kr && this.kr.spr.active && this.movers.some(m => m.a === this.kr)) { Sfx.bell(1); this.cameras.main.shake(120, 0.004); } } });
      },
      krampusEyes: async () => { if (this.kr) this.kr.eyes.setPosition(this.kr.x, this.kr.y - 52); },
      grab: async () => {
        const s = this.getActor('sib'), k = this.kr; s.x = px(6); s.y = py(10) - 2; this.syncNpcCollision(s); s.spr.setVisible(true).setPosition(s.x, s.y).setDepth(k.y + 1); this.face(s, 'up');
        this.cameras.main.shake(350, 0.012); Sfx.roar(); this.tweens.add({ targets: k.spr, scaleY: 1.18, duration: 380, yoyo: true });
        await this.wait(500); this.tweens.add({ targets: s.spr, y: s.y - 24, angle: 80, duration: 650 }); await this.wait(750); this.carry = { a: s, by: k };
      },
      krampusLeave: async () => { const k = this.kr; this.tweens.add({ targets: [k.spr, k.eyes, this.carry.a.spr], alpha: 0, duration: 700 }); await this.wait(800); this.carry = null; this.krTick.remove(); k.spr.destroy(); k.eyes.destroy(); this.kr = null; delete this.actors.krampus; },
      eyelid: async a => { await this.ui.eyelid(a.open, a.ms || 600); },
      wakeUp: async () => {
        Game.setFlag('night'); this.zzz && this.zzz.forEach(t => t.destroy()); this.player.spr.setVisible(true); this.refreshGear(); const s = this.getActor('sib'); if (s) { s.spr.setVisible(false); s.spr.setAngle(0); s.spr.setAlpha(1); }
        if (this.wind) this.wind.setFrequency(170); await this.ui.eyelid(1, 1100);
      },
      night: async () => {
        const st = Game.stats(); Game.S.hp = st.maxHp; Game.S.mp = st.maxMp; Game.setFlag('night'); this.aborted = true; this.ui.reset(); this.ui.setHud(false);
        this.cameras.main.fadeOut(900); await this.wait(950); this.scene.start('Cutscene', { id: 'night' });
      },
      krampusAppear: async () => {
        Sfx.bell(2); Sfx.gust(); this.cameras.main.fadeIn(700); this.cameras.main.shake(900, 0.008); const p = this.player;
        this.kr = this.add.sprite(p.x, p.y - 46, 'krampus_world', 0).setOrigin(0.5, 1).play('krampus_world_idle').setAlpha(0).setDepth(5001);
        this.tweens.add({ targets: this.kr, alpha: 1, duration: 900 }); await this.wait(1300); Sfx.roar();
      },
      krampusVanish: async () => { this.cameras.main.flash(500, 200, 0, 0); this.tweens.add({ targets: this.kr, alpha: 0, duration: 500, onComplete: () => this.kr.destroy() }); await this.wait(600); },
      battle: async enc => { this.startBattle(enc); await new Promise(() => {}); },
      ending: async () => { this.aborted = true; this.ui.reset(); this.ui.setHud(false); this.cameras.main.fadeOut(900); await this.wait(950); this.scene.start('Cutscene', { id: 'ending' }); },
    };
  }
}
