// The Map Renderer: draws a map, its grid, hot spots and tokens on a canvas, and turns pointer input into
// map-level events (a token dropped on a cell, a cell clicked). Plain JavaScript with no React, so fog of war,
// lighting and effects can grow here without the UI framework in the drawing loop. The React shell only gives it
// a canvas and calls its methods.
//
//   const r = new MapRenderer(canvas, { onTokenDrop: (id, x, y) => …, onCellClick: (cell, e) => … });
//   r.setHandlers({ onTokenPress: (token, e) => …, onTokenDoubleClick: (token, e) => …, onCellDoubleClick: (cell, e) => … }); // and any other handler
//   r.setMap({ src: url, grid: { size: 50, offsetX: 0, offsetY: 0, feet: 5 } });
//   r.setTokens([{ id: 'a', x: 10, y: 4, size: 1, name: 'Haku', color: '#d8a24a', hidden: false, movable: true }]);
//   (a token may also carry bar: {value, max}, drawn as a bar above it; marks: [{name, color}], drawn as dots;
//   auras: [{radius (ft), color}], drawn as circles under it; and active: true, a gold ring for its turn)
//   r.setHotspots([{ id: 'h', x: 3, y: 3, w: 2, h: 2, title: 'Pool', players: false }]);
//   r.setLighting({ on, gm, dark, walls, lights, doors, viewers, edit }); // see setLighting
//   r.setAreas([{ id, shape: 'cone', x, y, angle, size: 15, width: 5, color, label }]); // see shared/areas.js
//   r.setAreaDraft({ shape, size, width, color, origin: {x, y} or null }); // an area being placed
//   r.setWeather({ kind: 'rain' | 'snow' | 'fog' | 'ash' | 'none', strength: 1-3 });
//   r.destroy();
// Token and hot spot positions are in grid cells.

const DEFAULT_GRID = { size: 50, offsetX: 0, offsetY: 0, feet: 5, show: true, color: '#000000', opacity: 0.35 };
const BLANK = { width: 30 * 50, height: 20 * 50 }; // the area drawn when a map has no image
const PING_MS = 1600;

import { scene, inside, sight, blockers, seesRect } from '../shared/vision.js';
import { bounceLights } from '../shared/bounce.js';

/** How bright dim light is, `f` of the way from a light's bright edge (0) to its outer edge (1): fast falloff. */
const dimLevel = (f) => 0.6 * (1 - Math.min(1, Math.max(0, f))) ** 2.2;
import { outline, circleOf } from '../shared/areas.js';

export class MapRenderer {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas, { onView = null, onTokenDrop = null, onTokenClick = null, onCellClick = null, onCellDrag = null, onDoorClick = null } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.image = null;
    this.src = null;
    this.grid = { ...DEFAULT_GRID };
    this.tokens = [];
    this.hotspots = [];
    this.fog = null; // {cells: Set of "x,y" revealed cells, gm: bool} or null for no fog
    this.fogMask = null;
    this.lighting = null;
    this.lightMask = null;
    this.hover = null; // the map point under the pointer, while a wall or an area is being drawn
    this.areas = [];
    this.areaDraft = null;
    this.weather = { kind: 'none', strength: 2 };
    this.particles = [];
    this.auraCache = new Map(); // "x,y,r" -> sight polygon, so auras stop at walls
    this.pings = [];
    this.selected = null;
    this.preview = null; // a rectangle being drawn {x, y, w, h} in cells
    this.view = { x: 0, y: 0, scale: 1 };
    this.handlers = { onView, onTokenDrop, onTokenClick, onCellClick, onCellDrag, onDoorClick };
    this.dirty = true;
    this.frame = 0;
    this.drag = null;
    this.listeners = [];
    this.resize = new ResizeObserver(() => { this.fitCanvas(); if (!this.fitted) this.fit(); });
    this.resize.observe(canvas);
    this.on(canvas, 'pointerdown', (e) => this.pointerDown(e));
    this.on(window, 'pointermove', (e) => this.pointerMove(e));
    this.on(window, 'pointerup', (e) => this.pointerUp(e));
    this.on(canvas, 'wheel', (e) => this.wheel(e), { passive: false });
    this.on(canvas, 'contextmenu', (e) => e.preventDefault());
    this.on(canvas, 'dblclick', (e) => { const t = this.tokenAt(e); if (t) this.handlers.onTokenDoubleClick?.(t, e); else this.handlers.onCellDoubleClick?.(this.cellAt(e), e); });
    this.fitCanvas();
    this.loop();
  }

  on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this.listeners.push(() => target.removeEventListener(type, fn, opts));
  }

  /** Sets the handlers (they can change as the host re-renders). */
  setHandlers(h) { Object.assign(this.handlers, h); }

  /** Shows a map image (or none) with its grid. Resolves once the image has loaded. */
  setMap({ src, grid = {} }) {
    this.grid = { ...DEFAULT_GRID, ...grid };
    this.invalidate();
    if (src === this.src) return Promise.resolve(this.image);
    this.src = src;
    if (!src) { this.image = null; this.fit(); return Promise.resolve(null); }
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        if (this.src !== src) return resolve(null);
        const first = !this.image;
        this.image = img;
        this.lightMask = null;
        if (first || !this.fitted) this.fit();
        this.invalidate();
        resolve(img);
      };
      img.onerror = () => reject(new Error(`Could not load map ${src}`));
      img.src = src;
    });
  }

  setGrid(grid) { this.grid = { ...this.grid, ...grid }; this.lightMask = null; this.invalidate(); }
  setTokens(tokens) { this.tokens = tokens ?? []; this.invalidate(); }
  /**
   * Fog of war: {on, cells: ["x,y", ...] revealed cells, dim, gm}. Players see fog as solid black; the GM sees it as
   * a dark tint so the map under it stays readable. With vision on, revealed cells a Player doesn't see now are
   * drawn `dim` percent dark (default 50).
   */
  setFog(fog) {
    this.fog = fog?.on ? { cells: new Set(fog.cells ?? []), gm: !!fog.gm, dim: Number.isFinite(fog.dim) ? fog.dim / 100 : 0.5 } : null;
    this.fogMask = null;
    this.lightMask = null;
    this.invalidate();
  }
  /**
   * Walls, doors, lights and sight, all in map pixels:
   *   on       vision is on: Players see only what `viewers` see (black elsewhere)
   *   gm       the GM's view: walls, doors and lights are drawn, and darkness is only a tint
   *   dark     the map is dark: only lights (and darkvision) light it
   *   walls    [{id, x1, y1, x2, y2, door}]; doors {wallId: open}; lights [{id, x, y, bright, dim}] (feet)
   *   viewers  [{x, y, darkvision (feet)}]: the Player's tokens
 *   as       a token id while the GM looks through it: the map is drawn as that token sees it
 *   bounce   0-100, how strong light bounced off walls is on a dark map (default 50; looks only)
   *   edit     {draft: {x, y} or null, selected: id} while the Module Editor draws walls and lights
   */
  setLighting(l) {
    this.lighting = l ?? null;
    this.lightMask = null;
    this.auraCache.clear();
    this.invalidate();
  }
  setAreas(areas) { this.areas = areas ?? []; this.invalidate(); }
  setAreaDraft(d) { this.areaDraft = d ?? null; if (!d) this.hover = null; this.invalidate(); }
  setWeather(w) { this.weather = w ?? { kind: 'none', strength: 2 }; this.particles = []; this.invalidate(); }
  setHotspots(hotspots) { this.hotspots = hotspots ?? []; this.invalidate(); }
  setSelected(id) { this.selected = id; this.invalidate(); }
  setPreview(rect) { this.preview = rect; this.invalidate(); }
  /** Shows a short-lived ring at a cell. */
  ping(x, y, color = '#ffd34d') { this.pings.push({ x, y, color, at: performance.now() }); this.invalidate(); }
  invalidate() { this.dirty = true; }

  size() { return this.image ? { width: this.image.width, height: this.image.height } : BLANK; }

  /** Zooms so the whole map fits the canvas. */
  fit() {
    const { width, height } = this.cssSize();
    if (!width || !height) return;
    const m = this.size();
    const scale = Math.min(width / m.width, height / m.height) * 0.98;
    this.view = { scale, x: -(width / scale - m.width) / 2, y: -(height / scale - m.height) / 2 };
    this.fitted = true;
    this.changed();
  }

  /** Puts a grid cell (or the middle of a token `size` cells wide) in the middle of the view, keeping the zoom. */
  centerOn(x, y, size = 1) {
    const { width, height } = this.cssSize();
    const g = this.grid, s = this.view.scale;
    const px = g.offsetX + (x + size / 2) * g.size, py = g.offsetY + (y + size / 2) * g.size;
    this.view = { scale: s, x: px - width / s / 2, y: py - height / s / 2 };
    this.changed();
  }

  cssSize() {
    const r = this.canvas.getBoundingClientRect();
    return { width: r.width, height: r.height };
  }

  fitCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = this.cssSize();
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
    this.invalidate();
  }

  /** Map pixel under a client point. */
  mapPoint(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: this.view.x + (e.clientX - r.left) / this.view.scale, y: this.view.y + (e.clientY - r.top) / this.view.scale };
  }
  /** Grid cell under a client point. */
  cellAt(e) {
    const p = this.mapPoint(e);
    const g = this.grid;
    return { x: Math.floor((p.x - g.offsetX) / g.size), y: Math.floor((p.y - g.offsetY) / g.size) };
  }
  tokenAt(e) {
    const p = this.mapPoint(e);
    const g = this.grid;
    const tokens = this.shownTokens();
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = tokens[i];
      const n = t.size ?? 1;
      const x0 = g.offsetX + t.x * g.size, y0 = g.offsetY + t.y * g.size;
      if (p.x >= x0 && p.x < x0 + n * g.size && p.y >= y0 && p.y < y0 + n * g.size) return t;
    }
    return null;
  }

  pointerDown(e) {
    const token = e.button === 0 ? this.tokenAt(e) : null;
    const cell = this.cellAt(e);
    // Left button on a movable token drags it; with a cell drag handler it draws a rectangle; otherwise it pans.
    const mode = token ? 'token' : e.button === 0 && this.handlers.onCellDrag && !e.altKey ? 'rect' : 'pan';
    this.drag = { mode, token, start: cell, cell, point: this.mapPoint(e), sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y, moved: false, shift: e.shiftKey };
    this.canvas.setPointerCapture?.(e.pointerId);
    if (token) this.handlers.onTokenPress?.(token, e); // pressed, before any click or drag
  }

  pointerMove(e) {
    const d = this.drag;
    if (!d) {
      if ((this.lighting?.edit?.draft || this.areaDraft) && e.target === this.canvas) { this.hover = this.mapPoint(e); this.invalidate(); }
      return;
    }
    if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 4) d.moved = true;
    if (!d.moved) return;
    if (d.mode === 'pan' || (d.mode === 'token' && !d.token.movable)) {
      const s = this.view.scale;
      this.view.x = d.vx - (e.clientX - d.sx) / s;
      this.view.y = d.vy - (e.clientY - d.sy) / s;
      this.changed();
    } else if (d.mode === 'token') {
      const p = this.mapPoint(e);
      const g = this.grid;
      const n = d.token.size ?? 1;
      d.cell = { x: Math.round((p.x - g.offsetX) / g.size - n / 2), y: Math.round((p.y - g.offsetY) / g.size - n / 2) };
      this.invalidate();
    } else if (d.mode === 'rect') {
      d.cell = this.cellAt(e);
      this.preview = rectOf(d.start, d.cell);
      this.invalidate();
    }
  }

  pointerUp(e) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const h = this.handlers;
    if (d.mode === 'token' && d.token.movable && d.moved) {
      if (d.cell.x !== d.token.x || d.cell.y !== d.token.y) h.onTokenDrop?.(d.token.id, d.cell.x, d.cell.y);
    } else if (d.mode === 'rect' && d.moved) {
      const r = rectOf(d.start, d.cell);
      this.preview = null;
      h.onCellDrag?.(r, e);
    } else if (!d.moved) {
      const door = !d.token && h.onDoorClick ? this.doorAt(d.point) : null;
      if (door) h.onDoorClick(door, e);
      else if (d.token) h.onTokenClick?.(d.token, e);
      else h.onCellClick?.(d.start, e, d.point);
    }
    this.invalidate();
  }

  wheel(e) {
    e.preventDefault();
    const r = this.canvas.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const before = { x: this.view.x + px / this.view.scale, y: this.view.y + py / this.view.scale };
    const scale = Math.min(8, Math.max(0.05, this.view.scale * Math.exp(-e.deltaY * 0.0015)));
    this.view = { scale, x: before.x - px / scale, y: before.y - py / scale };
    this.changed();
  }

  changed() {
    this.invalidate();
    this.handlers.onView?.({ ...this.view });
  }

  loop() {
    this.frame = requestAnimationFrame(() => this.loop());
    if (this.pings.length || this.weather.kind !== 'none') this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    this.draw();
  }

  draw() {
    const { ctx, canvas } = this;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0d0e11';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const { x, y, scale } = this.view;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, -x * scale * dpr, -y * scale * dpr);
    const m = this.size();
    if (this.image) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.image, 0, 0);
    } else {
      ctx.fillStyle = '#1b1e24';
      ctx.fillRect(0, 0, m.width, m.height);
    }
    this.drawGrid(scale * dpr, m);
    this.drawFog(m);
    this.drawLighting(m, scale);
    this.drawHotspots(scale);
    this.drawAreas(scale);
    this.drawTokens(scale);
    this.drawPings();
    this.drawWeather(dpr);
  }

  drawGrid(pxScale, m) {
    const g = this.grid;
    if (!g.show || g.size < 2) return;
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha = g.opacity;
    ctx.strokeStyle = g.color;
    ctx.lineWidth = 1 / pxScale;
    ctx.beginPath();
    const x0 = ((g.offsetX % g.size) + g.size) % g.size;
    const y0 = ((g.offsetY % g.size) + g.size) % g.size;
    for (let gx = x0; gx <= m.width; gx += g.size) { ctx.moveTo(gx, 0); ctx.lineTo(gx, m.height); }
    for (let gy = y0; gy <= m.height; gy += g.size) { ctx.moveTo(0, gy); ctx.lineTo(m.width, gy); }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draws the fog from a mask with one pixel per grid cell, so the cost doesn't grow with the number of revealed
   * cells. The mask is scaled up a few pixels per cell and blurred by about half a cell, so its edges are soft
   * rather than stair steps. It reaches one cell past each edge of the map.
   */
  drawFog(m) {
    if (!this.fog) return;
    const g = this.grid;
    if (g.size < 2) return;
    const x0 = Math.floor(-g.offsetX / g.size) - 1, y0 = Math.floor(-g.offsetY / g.size) - 1;
    const cols = Math.ceil((m.width - g.offsetX) / g.size) - x0 + 1, rows = Math.ceil((m.height - g.offsetY) / g.size) - y0 + 1;
    const key = `${x0},${y0},${cols},${rows}`;
    if (!this.fogMask || this.fogMask.key !== key) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, cols); c.height = Math.max(1, rows);
      const cx = c.getContext('2d');
      const img = cx.createImageData(c.width, c.height);
      for (let i = 0; i < img.data.length; i += 4) { img.data[i] = 13; img.data[i + 1] = 14; img.data[i + 2] = 17; img.data[i + 3] = 255; }
      for (const k of this.fog.cells) {
        const [x, y] = k.split(',').map(Number);
        const cx2 = x - x0, cy2 = y - y0;
        if (cx2 >= 0 && cy2 >= 0 && cx2 < c.width && cy2 < c.height) img.data[(cy2 * c.width + cx2) * 4 + 3] = 0;
      }
      cx.putImageData(img, 0, 0);
      // Up to 8 pixels a cell (under 4096 pixels a side), blurred.
      const r = Math.max(1, Math.min(8, Math.floor(4096 / Math.max(c.width, c.height))));
      const big = document.createElement('canvas');
      big.width = c.width * r; big.height = c.height * r;
      const bx = big.getContext('2d');
      bx.imageSmoothingEnabled = false;
      bx.drawImage(c, 0, 0, big.width, big.height);
      let out = big;
      const soft = document.createElement('canvas');
      soft.width = big.width; soft.height = big.height;
      const sx = soft.getContext('2d');
      if ('filter' in sx) { sx.filter = `blur(${r * 0.5}px)`; sx.drawImage(big, 0, 0); out = soft; } // else hard edges
      this.fogMask = { key, canvas: out };
    }
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, m.width, m.height);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = this.fog.gm ? 0.55 : 1;
    ctx.drawImage(this.fogMask.canvas, g.offsetX + x0 * g.size, g.offsetY + y0 * g.size, cols * g.size, rows * g.size);
    ctx.restore();
  }

  polyPath(poly) {
    const { ctx } = this;
    ctx.beginPath();
    for (let i = 0; i < poly.length; i += 2) (i ? ctx.lineTo : ctx.moveTo).call(ctx, poly[i], poly[i + 1]);
    ctx.closePath();
  }

  /** Areas on the map, and the one being placed (aimed at the pointer). Labels sit at each area's origin. */
  drawAreas(scale) {
    const list = [...this.areas];
    const d = this.areaDraft;
    if (d && (d.origin || this.hover)) {
      const o = d.origin ?? this.hover;
      const to = this.hover ?? o;
      list.push({ ...d, x: o.x, y: o.y, angle: d.origin ? Math.atan2(to.y - o.y, to.x - o.x) : 0, draft: true });
    }
    const { ctx } = this;
    const px = 1 / scale;
    for (const a of list) {
      ctx.save();
      const poly = outline(a, this.grid);
      if (poly) this.polyPath(poly);
      else { const c = circleOf(a, this.grid); ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); }
      ctx.fillStyle = hexA(a.color ?? '#e85d3a', a.draft ? 0.18 : 0.25);
      ctx.fill();
      ctx.strokeStyle = a.color ?? '#e85d3a';
      ctx.lineWidth = 2 * px;
      if (a.draft) ctx.setLineDash([6 * px, 4 * px]);
      ctx.stroke();
      if (a.label) {
        ctx.font = `600 ${Math.max(9, this.grid.size * 0.24)}px system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillStyle = '#fff';
        ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
        ctx.fillText(a.label, a.x, a.y - 4 * px);
      }
      ctx.restore();
    }
  }

  /** Weather drawn over the whole view in screen space: rain streaks, snow flakes, drifting fog or ash. */
  drawWeather(dpr) {
    const w = this.weather;
    if (!w || w.kind === 'none') return;
    const { ctx, canvas } = this;
    const W = canvas.width, H = canvas.height, k = w.strength ?? 2;
    const want = { rain: 140, snow: 110, ash: 70, fog: 6 }[w.kind] * k;
    const now = performance.now() / 1000;
    const spawn = (anywhere) => ({
      x: Math.random() * W, y: anywhere ? Math.random() * H : -20 * dpr, s: 0.5 + Math.random(), p: Math.random() * Math.PI * 2,
    });
    while (this.particles.length < want) this.particles.push(spawn(true));
    if (this.particles.length > want) this.particles.length = want;
    const dt = Math.min(0.05, now - (this.lastWeather ?? now));
    this.lastWeather = now;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (w.kind === 'fog') {
      for (const f of this.particles) {
        f.x += (12 + 10 * f.s) * dt * dpr;
        if (f.x > W + 300 * dpr) Object.assign(f, spawn(true), { x: -300 * dpr });
        const r = (180 + 120 * f.s) * dpr;
        const gr = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
        gr.addColorStop(0, `rgba(210, 215, 225, ${0.05 + 0.03 * k})`); gr.addColorStop(1, 'rgba(210, 215, 225, 0)');
        ctx.fillStyle = gr;
        ctx.fillRect(f.x - r, f.y - r, r * 2, r * 2);
      }
    } else {
      for (const f of this.particles) {
        if (w.kind === 'rain') { f.x += 120 * dt * dpr; f.y += (700 + 300 * f.s) * dt * dpr; }
        else if (w.kind === 'snow') { f.x += Math.sin(now + f.p) * 25 * dt * dpr; f.y += (40 + 40 * f.s) * dt * dpr; }
        else { f.x += (30 + Math.sin(now * 0.7 + f.p) * 20) * dt * dpr; f.y += (18 + 14 * f.s) * dt * dpr; }
        if (f.y > H + 20 * dpr || f.x > W + 20 * dpr) Object.assign(f, spawn(false), { x: Math.random() * W * 1.2 - W * 0.2 });
        if (w.kind === 'rain') {
          ctx.strokeStyle = 'rgba(170, 195, 230, 0.45)'; ctx.lineWidth = dpr;
          ctx.beginPath(); ctx.moveTo(f.x, f.y); ctx.lineTo(f.x - 3 * dpr, f.y - 14 * dpr * f.s); ctx.stroke();
        } else {
          ctx.fillStyle = w.kind === 'snow' ? 'rgba(255, 255, 255, 0.85)' : `rgba(${f.p > 5 ? '255, 140, 60' : '120, 115, 110'}, 0.7)`;
          ctx.beginPath(); ctx.arc(f.x, f.y, (w.kind === 'snow' ? 1.5 + 1.5 * f.s : 1 + f.s) * dpr, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  /** The door (wall) whose middle is near a map point, if any is drawn there. */
  doorAt(p) {
    const l = this.lighting;
    if (!l?.walls) return null;
    const reach = Math.max(this.grid.size * 0.35, 8 / this.view.scale);
    return l.walls.find((w) => w.door && this.doorShown(w) && Math.hypot((w.x1 + w.x2) / 2 - p.x, (w.y1 + w.y2) / 2 - p.y) <= reach) ?? null;
  }
  doorShown(w) {
    const l = this.lighting;
    if (l.gm || !l.on) return true;
    // The door's middle sits on the edge of what is seen, so test a point just off it on either side.
    const mx = (w.x1 + w.x2) / 2, my = (w.y1 + w.y2) / 2;
    const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1) || 1, nx = -(w.y2 - w.y1) / len * 3, ny = (w.x2 - w.x1) / len * 3;
    return (this.sightScene()?.viewers ?? []).some((v) => inside(mx + nx, my + ny, v.poly) || inside(mx - nx, my - ny, v.poly));
  }
  /**
   * How lit a map point is, 0 (dark) to 1 (bright light): 1 on a lit map or with no lighting, otherwise the most
   * any light, bounced light or (in a Player's view) darkvision gives it. Kept per point until lighting changes.
   */
  lightLevel(px, py) {
    const l = this.lighting;
    if (!l?.dark || l.gm || !l.on) return 1; // tokens fade only in a Player's view (or the GM's through a token)
    const sc = this.sightScene();
    const cache = (this.lightMask.levels ??= new Map());
    const key = `${px},${py}`;
    if (cache.has(key)) return cache.get(key);
    let level = 0;
    for (const li of sc.lights) {
      const d = Math.hypot(px - li.x, py - li.y);
      if (d > li.bright + li.dim || !inside(px, py, li.poly)) continue;
      level = Math.max(level, d <= li.bright ? 1 : dimLevel((d - li.bright) / Math.max(1, li.dim)));
      if (level >= 1) break;
    }
    let bounced = 0;
    for (const b of sc.bounces ?? []) {
      const d = Math.hypot(px - b.x, py - b.y);
      if (d < b.radius && inside(px, py, b.poly)) bounced += b.strength * (1 - d / b.radius);
    }
    level = Math.min(1, Math.max(level, Math.min(0.5, bounced)));
    if (!l.gm) for (const v of sc.viewers) {
      if (v.darkvision > 0 && Math.hypot(px - v.x, py - v.y) <= v.darkvision && inside(px, py, v.poly)) level = Math.max(level, 0.4);
    }
    if (cache.size > 500) cache.clear();
    cache.set(key, level);
    return level;
  }
  /** Sight and light polygons for the current walls, doors, lights and viewers (worked out once per change). */
  sightScene() {
    const l = this.lighting;
    if (!l) return null;
    if (this.lightMask?.scene) return this.lightMask.scene;
    const m = this.size();
    const sc = scene({ walls: l.walls ?? [], doors: l.doors ?? {}, lights: l.lights ?? [], dark: l.dark, grid: this.grid, width: m.width, height: m.height },
      l.gm ? [] : (l.viewers ?? []));
    // Bounced light depends only on lights, walls and doors, so it is kept while tokens move.
    const strength = sc.dark ? (l.bounce ?? 50) / 100 : 0;
    const key = strength > 0 ? JSON.stringify([l.walls, l.lights, l.doors, this.grid, m.width, m.height, strength]) : '';
    if (this.bounceCache?.key !== key) {
      this.bounceCache = { key, lights: strength > 0 ? bounceLights(sc.lights, blockers({ walls: l.walls ?? [], doors: l.doors ?? {}, width: m.width, height: m.height }), { strength }) : [] };
    }
    sc.bounces = this.bounceCache.lights;
    this.lightMask = { ...(this.lightMask ?? {}), scene: sc };
    return sc;
  }

  /**
   * Darkness and sight. Players: black where none of their tokens see (or where it's dark and no light or
   * darkvision reaches), half-dark in dim light and darkvision. The GM: a light tint where it's dark, plus the
   * walls, doors and lights. Drawn on a half-size mask, then over the map.
   */
  drawLighting(m, scale) {
    const l = this.lighting;
    if (!l) return;
    const { ctx } = this;
    const playerView = l.on && !l.gm;
    if (playerView || (l.gm && l.dark)) {
      const sc = this.sightScene();
      // Soft shadow edges: the mask is blurred by about half a grid cell. It has a dark border three times
      // as wide as the blur, so the map's own edges stay dark.
      const k = 0.5;
      const soft = Math.max(2, Math.round((this.grid.size ?? 50) * k * 0.5));
      const pad = soft * 3;
      if (!this.lightMask.canvas) {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.ceil(m.width * k)) + pad * 2; c.height = Math.max(1, Math.ceil(m.height * k)) + pad * 2;
        const x = c.getContext('2d');
        x.fillStyle = 'rgb(13,14,17)';
        x.fillRect(0, 0, c.width, c.height);
        x.translate(pad, pad);
        x.scale(k, k);
        x.globalCompositeOperation = 'destination-out';
        const path = (poly) => { x.beginPath(); for (let i = 0; i < poly.length; i += 2) (i ? x.lineTo : x.moveTo).call(x, poly[i], poly[i + 1]); x.closePath(); };
        // A light: full inside its bright radius; its dim light starts at 60% and falls off fast, to nothing at
        // its edge (`fade` off keeps it even, as darkvision is).
        const glow = (cx, cy, bright, dim, strength = 1, fade = true) => {
          const r = bright + dim;
          if (r <= 0) return;
          const gr = x.createRadialGradient(cx, cy, 0, cx, cy, r);
          const e = Math.min(1, bright / r);
          gr.addColorStop(0, `rgba(0,0,0,${strength})`);
          gr.addColorStop(e, `rgba(0,0,0,${strength})`);
          if (dim > 0 && fade) {
            for (const f of [0.001, 0.25, 0.5, 0.75, 1]) gr.addColorStop(Math.min(1, e + (1 - e) * f), `rgba(0,0,0,${strength * dimLevel(f)})`);
          } else {
            gr.addColorStop(Math.min(1, e + 0.001), `rgba(0,0,0,${strength * 0.6})`);
            gr.addColorStop(1, `rgba(0,0,0,${dim > 0 ? strength * 0.45 : strength})`);
          }
          x.fillStyle = gr;
          x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill();
        };
        const lit = () => {
          if (!sc.dark) { x.fillStyle = '#000'; x.fillRect(0, 0, m.width, m.height); return; }
          for (const li of sc.lights) { x.save(); path(li.poly); x.clip(); glow(li.x, li.y, li.bright, li.dim); x.restore(); }
          // Indirect light: each bounce a soft glow fading to nothing at its radius.
          for (const b of sc.bounces ?? []) {
            x.save(); path(b.poly); x.clip();
            const gr = x.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.radius);
            gr.addColorStop(0, `rgba(0,0,0,${Math.min(1, b.strength)})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
            x.fillStyle = gr;
            x.beginPath(); x.arc(b.x, b.y, b.radius, 0, Math.PI * 2); x.fill();
            x.restore();
          }
        };
        if (playerView) {
          // Explored fog: cells the Players have seen before show through, darkened, where no token sees now.
          if (this.fog?.cells.size && this.fog.dim < 1) {
            const g = this.grid;
            x.fillStyle = `rgba(0,0,0,${1 - this.fog.dim})`;
            x.beginPath();
            for (const key of this.fog.cells) {
              const [cx, cy] = key.split(',').map(Number);
              x.rect(g.offsetX + cx * g.size, g.offsetY + cy * g.size, g.size, g.size);
            }
            x.fill();
          }
          for (const v of sc.viewers) {
            x.save(); path(v.poly); x.clip();
            lit();
            if (sc.dark && v.darkvision > 0) glow(v.x, v.y, 0, v.darkvision, 0.75, false);
            x.restore();
          }
        } else lit();
        let out = c;
        const b = document.createElement('canvas');
        b.width = c.width; b.height = c.height;
        const bx = b.getContext('2d');
        if ('filter' in bx) { // browsers without canvas filters keep hard edges
          bx.filter = `blur(${soft}px)`;
          bx.drawImage(c, 0, 0);
          out = b;
        }
        this.lightMask.canvas = out;
      }
      ctx.save();
      ctx.globalAlpha = playerView ? 1 : 0.45;
      ctx.imageSmoothingEnabled = true;
      const mc = this.lightMask.canvas;
      ctx.drawImage(mc, pad, pad, mc.width - pad * 2, mc.height - pad * 2, 0, 0, m.width, m.height);
      ctx.restore();
      // Colored lights tint what they light (only what the Player's tokens see, in a Player's view). The tint is
      // drawn on its own half-size canvas and blurred like the darkness, so its shadow edges are soft too.
      const colored = [...sc.lights.filter((li) => li.color), ...(sc.bounces ?? []).filter((b) => b.color)];
      if (colored.length) {
        if (!this.lightMask.tint) {
          const t = document.createElement('canvas');
          t.width = mc.width; t.height = mc.height;
          const tx = t.getContext('2d');
          tx.translate(pad, pad);
          tx.scale(k, k);
          const tpath = (poly) => { tx.beginPath(); for (let i = 0; i < poly.length; i += 2) (i ? tx.lineTo : tx.moveTo).call(tx, poly[i], poly[i + 1]); tx.closePath(); };
          const clips = playerView ? sc.viewers.map((v) => v.poly) : [null];
          for (const clip of clips) {
            tx.save();
            if (clip) { tpath(clip); tx.clip(); }
            // Where lights overlap the stronger tint wins (they don't add up), so several lights never wash the map out.
            tx.globalCompositeOperation = 'lighten';
            for (const li of colored) {
              const r = li.radius ?? li.bright + li.dim;
              if (r <= 0) continue;
              tx.save();
              tpath(li.poly); tx.clip();
              const gr = tx.createRadialGradient(li.x, li.y, 0, li.x, li.y, r);
              gr.addColorStop(0, hexA(li.color, li.radius ? Math.min(0.15, li.strength * 0.4) : 0.35)); gr.addColorStop(1, hexA(li.color, 0));
              tx.fillStyle = gr;
              tx.beginPath(); tx.arc(li.x, li.y, r, 0, Math.PI * 2); tx.fill();
              tx.restore();
            }
            tx.restore();
          }
          let tint = t;
          const tb = document.createElement('canvas');
          tb.width = t.width; tb.height = t.height;
          const tbx = tb.getContext('2d');
          if ('filter' in tbx) { tbx.filter = `blur(${soft}px)`; tbx.drawImage(t, 0, 0); tint = tb; }
          this.lightMask.tint = tint;
        }
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(this.lightMask.tint, pad, pad, mc.width - pad * 2, mc.height - pad * 2, 0, 0, m.width, m.height);
        ctx.restore();
      }
    }
    // Walls, doors and lights.
    ctx.save();
    ctx.lineCap = 'round';
    const px = 1 / scale;
    if (l.gm) {
      for (const w of l.walls ?? []) {
        const sel = l.edit?.selected === w.id;
        ctx.strokeStyle = sel ? '#ffd34d' : w.door ? '#d8a24a' : '#e8edf5';
        ctx.lineWidth = (sel ? 5 : 3) * px;
        ctx.setLineDash(w.door && l.doors?.[w.id] ? [6 * px, 6 * px] : []);
        ctx.beginPath(); ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const li of l.lights ?? []) {
        if (li.token) continue; // a light a token carries shows on the map, not as a marker
        const sel = l.edit?.selected === li.id;
        const ft = (f) => (f / (this.grid.feet || 5)) * this.grid.size;
        ctx.strokeStyle = sel ? '#ffd34d' : 'rgba(255, 211, 77, 0.6)';
        ctx.lineWidth = 1.5 * px;
        ctx.setLineDash([4 * px, 4 * px]);
        ctx.beginPath(); ctx.arc(li.x, li.y, ft(li.bright), 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(li.x, li.y, ft(li.bright + li.dim), 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#ffd34d';
        ctx.beginPath(); ctx.arc(li.x, li.y, 6 * px, 0, Math.PI * 2); ctx.fill();
      }
      const draft = l.edit?.draft;
      if (draft) {
        ctx.fillStyle = '#ffd34d';
        ctx.beginPath(); ctx.arc(draft.x, draft.y, 5 * px, 0, Math.PI * 2); ctx.fill();
        if (this.hover) {
          const to = l.edit.snap ? l.edit.snap(this.hover) : this.hover;
          ctx.strokeStyle = 'rgba(255, 211, 77, 0.8)'; ctx.lineWidth = 3 * px;
          ctx.beginPath(); ctx.moveTo(draft.x, draft.y); ctx.lineTo(to.x, to.y); ctx.stroke();
        }
      }
    }
    // Doors: a small block in the middle, filled when closed. Players see the doors their tokens can see.
    for (const w of l.walls ?? []) {
      if (!w.door || !this.doorShown(w)) continue;
      const mx = (w.x1 + w.x2) / 2, my = (w.y1 + w.y2) / 2;
      const a = Math.atan2(w.y2 - w.y1, w.x2 - w.x1);
      const len = Math.min(Math.hypot(w.x2 - w.x1, w.y2 - w.y1), this.grid.size * 0.6), th = this.grid.size * 0.18;
      ctx.save();
      ctx.translate(mx, my); ctx.rotate(a);
      ctx.fillStyle = l.doors?.[w.id] ? 'rgba(216, 162, 74, 0.25)' : '#8a5a2b';
      ctx.strokeStyle = '#d8a24a'; ctx.lineWidth = 2 * px;
      ctx.fillRect(-len / 2, -th / 2, len, th); ctx.strokeRect(-len / 2, -th / 2, len, th);
      ctx.restore();
    }
    ctx.restore();
  }

  cellRect(r) {
    const g = this.grid;
    return [g.offsetX + r.x * g.size, g.offsetY + r.y * g.size, r.w * g.size, r.h * g.size];
  }

  drawHotspots(scale) {
    const { ctx } = this;
    const g = this.grid;
    const all = this.preview ? [...this.hotspots, { ...this.preview, preview: true }] : this.hotspots;
    for (const h of all) {
      const [x, y, w, hh] = this.cellRect(h);
      ctx.save();
      ctx.fillStyle = h.preview ? 'rgba(106,168,232,0.25)' : h.players ? 'rgba(108,196,138,0.18)' : 'rgba(216,162,74,0.18)';
      ctx.strokeStyle = h.preview ? '#6aa8e8' : h.players ? '#6cc48a' : '#d8a24a';
      ctx.lineWidth = (h.id && h.id === this.selected ? 4 : 2) / scale;
      ctx.setLineDash([8 / scale, 5 / scale]);
      ctx.fillRect(x, y, w, hh);
      ctx.strokeRect(x, y, w, hh);
      if (h.title) {
        ctx.setLineDash([]);
        const fs = Math.max(11 / scale, g.size * 0.3);
        ctx.font = `600 ${fs}px system-ui, sans-serif`;
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        const tw = ctx.measureText(h.title).width;
        ctx.fillRect(x + 3 / scale, y + 3 / scale, tw + 8 / scale, fs + 6 / scale);
        ctx.fillStyle = '#fff';
        ctx.fillText(h.title, x + 7 / scale, y + 6 / scale);
      }
      ctx.restore();
    }
  }

  /**
   * The tokens to draw. While the GM looks through a token (lighting.as), only the tokens it sees, itself and the
   * one being dragged; a Player is only sent what they see, so for them it is every token.
   */
  shownTokens() {
    const l = this.lighting;
    if (!l?.as) return this.tokens;
    const sc = this.sightScene();
    const g = this.grid;
    return this.tokens.filter((t) => t.id === l.as || t.id === this.drag?.token?.id
      || seesRect(sc, g.offsetX + t.x * g.size, g.offsetY + t.y * g.size, (t.size ?? 1) * g.size, (t.size ?? 1) * g.size));
  }

  drawTokens(scale) {
    const { ctx } = this;
    const g = this.grid;
    const d = this.drag;
    const tokens = this.shownTokens();
    // Auras first, under every token: a soft circle {radius (ft), color} reaching that far past the token's edge.
    for (const t of tokens) {
      if (!t.auras?.length) continue;
      const n = t.size ?? 1;
      const at = d?.mode === 'token' && d.moved && d.token.id === t.id && t.movable ? d.cell : t;
      const cx = g.offsetX + (at.x + n / 2) * g.size, cy = g.offsetY + (at.y + n / 2) * g.size;
      for (const a of t.auras) {
        const r = (a.radius / (g.feet || 5) + n / 2) * g.size;
        const color = a.color ?? '#7e57c2';
        ctx.save();
        // Walls stop an aura: clip it to what its token sees.
        const walls = this.lighting?.walls;
        if (walls?.length) {
          const key = `${cx},${cy}`;
          let poly = this.auraCache.get(key);
          if (!poly) {
            const m = this.size();
            poly = sight(cx, cy, blockers({ walls, doors: this.lighting.doors ?? {}, width: m.width, height: m.height }));
            if (this.auraCache.size > 200) this.auraCache.clear();
            this.auraCache.set(key, poly);
          }
          this.polyPath(poly); ctx.clip();
        }
        const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        gr.addColorStop(0, hexA(color, t.hidden ? 0.05 : 0.10));
        gr.addColorStop(0.75, hexA(color, t.hidden ? 0.08 : 0.18));
        gr.addColorStop(1, hexA(color, t.hidden ? 0.12 : 0.28));
        ctx.fillStyle = gr;
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = t.hidden ? 0.3 : 0.6;
        ctx.strokeStyle = a.color ?? '#7e57c2';
        ctx.lineWidth = 2 / Math.min(1, scale);
        ctx.setLineDash([6 / Math.min(1, scale), 4 / Math.min(1, scale)]);
        ctx.stroke();
        ctx.restore();
      }
    }
    for (const t of tokens) {
      const n = t.size ?? 1;
      const at = d?.mode === 'token' && d.moved && d.token.id === t.id && t.movable ? d.cell : t;
      const cx = g.offsetX + (at.x + n / 2) * g.size;
      const cy = g.offsetY + (at.y + n / 2) * g.size;
      const r = (n * g.size) / 2 - 3;
      ctx.save();
      // A token in the dark fades: the less light where it stands, the more see-through (a Player's own tokens
      // less so, so they can find them).
      // Creatures nobody plays (monsters, NPCs: no owner) fade further and darken too, so one in dim light lurks.
      const level = this.lightLevel(cx, cy);
      const mob = t.owner == null;
      const shade = mob ? 0.1 + 0.9 * level ** 1.5 : 0.3 + 0.7 * level; // a monster at the far edge of dim light: 90% see-through
      ctx.globalAlpha = (t.hidden ? 0.45 : 1) * (t.mine ? Math.max(0.55, shade) : shade);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = t.color ?? '#6aa8e8';
      // A soft shadow under each token lifts it off the map.
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = g.size * 0.18 * scale;
      ctx.shadowOffsetY = g.size * 0.06 * scale;
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = (t.id === this.selected ? 4 : 2.5) / Math.min(1, scale);
      ctx.strokeStyle = t.id === this.selected ? '#ffffff' : '#111';
      ctx.stroke();
      // The token whose turn it is in a fight (active: true): a gold ring around it.
      if (t.active) {
        ctx.beginPath();
        ctx.arc(cx, cy, r + 4 / Math.min(1, scale), 0, Math.PI * 2);
        ctx.lineWidth = 3 / Math.min(1, scale);
        ctx.strokeStyle = '#ffd34d';
        ctx.stroke();
      }
      const label = initials(t.name);
      if (label) {
        ctx.font = `700 ${Math.max(10, n * g.size * 0.32)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#111';
        ctx.fillText(label, cx, cy + 1);
      }
      if (mob && level < 1) {
        ctx.beginPath();
        ctx.arc(cx, cy, r + 1, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(8, 9, 12, ${(0.7 * (1 - level)).toFixed(3)})`;
        ctx.fill();
      }
      if (t.name && scale * g.size > 28) {
        ctx.font = `600 ${Math.max(9, g.size * 0.22)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const tw = ctx.measureText(t.name).width;
        const ty = cy + r + 3;
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        ctx.fillRect(cx - tw / 2 - 4, ty - 1, tw + 8, g.size * 0.22 + 5);
        ctx.fillStyle = '#fff';
        ctx.fillText(t.name, cx, ty + 1);
      }
      // Markers: a dot per condition or effect, {name, color}, in a row along the token's top edge.
      if (t.marks?.length) {
        const dr = Math.max(3, g.size * 0.09);
        const shown = t.marks.slice(0, Math.max(1, Math.floor((n * g.size) / (dr * 2.4))));
        shown.forEach((m, i) => {
          const mx = cx - r + dr + i * dr * 2.3, my = cy - r * 0.55;
          ctx.beginPath(); ctx.arc(mx, my, dr, 0, Math.PI * 2);
          ctx.fillStyle = m.color ?? '#78909c'; ctx.fill();
          ctx.lineWidth = 1.5 / Math.min(1, scale); ctx.strokeStyle = '#111'; ctx.stroke();
        });
      }
      // A bar over the token, {value, max} (hit points in 5e); the Rule Set says which state field it is.
      if (t.bar && t.bar.max > 0) {
        const frac = Math.max(0, Math.min(1, t.bar.value / t.bar.max));
        const bw = n * g.size * 0.8, bh = Math.max(4, g.size * 0.09);
        const bx = cx - bw / 2, by = cy - r - bh - 2;
        ctx.fillStyle = 'rgba(0,0,0,0.75)';
        ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
        ctx.fillStyle = frac > 0.5 ? '#5fbf6a' : frac > 0.25 ? '#e0b040' : '#e05a4a';
        ctx.fillRect(bx, by, bw * frac, bh);
      }
      ctx.restore();
    }
  }

  drawPings() {
    const now = performance.now();
    this.pings = this.pings.filter((p) => now - p.at < PING_MS);
    const { ctx } = this;
    const g = this.grid;
    for (const p of this.pings) {
      const k = (now - p.at) / PING_MS;
      ctx.save();
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = g.size * 0.12;
      ctx.beginPath();
      ctx.arc(g.offsetX + (p.x + 0.5) * g.size, g.offsetY + (p.y + 0.5) * g.size, g.size * (0.4 + k * 1.6), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    for (const off of this.listeners) off();
    this.listeners = [];
  }
}

/** A #rrggbb color with an alpha, as rgba(). */
const hexA = (hex, a) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  const n = m ? parseInt(m[1], 16) : 0x7e57c2;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};
const rectOf = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 });
const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '';
