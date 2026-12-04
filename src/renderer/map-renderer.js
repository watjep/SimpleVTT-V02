// The Map Renderer: draws a map, its grid and its tokens on a canvas. Plain JavaScript with no React, so it
// can grow fog of war, lighting and effects without the UI framework in the drawing loop. The React shell only
// gives it a canvas and calls its methods.
//
//   const r = new MapRenderer(canvas);
//   r.setMap({ src: url, grid: { size: 50, offsetX: 0, offsetY: 0, feet: 5 } });
//   r.setTokens([{ id: 'a', x: 10, y: 4, size: 1, label: 'Haku', color: '#d8a24a' }]); // x, y in grid cells
//   r.destroy();

const DEFAULT_GRID = { size: 50, offsetX: 0, offsetY: 0, feet: 5, show: true, color: '#000000', opacity: 0.35 };

export class MapRenderer {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas, { onView = null } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.image = null;
    this.grid = { ...DEFAULT_GRID };
    this.tokens = [];
    this.view = { x: 0, y: 0, scale: 1 }; // map pixel at the canvas origin, and screen pixels per map pixel
    this.onView = onView;
    this.dirty = true;
    this.frame = 0;
    this.drag = null;
    this.listeners = [];
    this.resize = new ResizeObserver(() => this.fitCanvas());
    this.resize.observe(canvas);
    this.on(canvas, 'pointerdown', (e) => this.pointerDown(e));
    this.on(window, 'pointermove', (e) => this.pointerMove(e));
    this.on(window, 'pointerup', () => { this.drag = null; });
    this.on(canvas, 'wheel', (e) => this.wheel(e), { passive: false });
    this.fitCanvas();
    this.loop();
  }

  on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this.listeners.push(() => target.removeEventListener(type, fn, opts));
  }

  /** Shows a map image with its grid. Resolves once the image has loaded. */
  setMap({ src, grid = {} }) {
    this.grid = { ...DEFAULT_GRID, ...grid };
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => { this.image = img; this.fit(); resolve(img); };
      img.onerror = () => reject(new Error(`Could not load map ${src}`));
      img.src = src;
    });
  }

  setGrid(grid) { this.grid = { ...this.grid, ...grid }; this.invalidate(); }
  setTokens(tokens) { this.tokens = tokens; this.invalidate(); }
  invalidate() { this.dirty = true; }

  /** Zooms so the whole map fits the canvas. */
  fit() {
    const { width, height } = this.cssSize();
    if (!this.image || !width || !height) return;
    const scale = Math.min(width / this.image.width, height / this.image.height) * 0.98;
    this.view = {
      scale,
      x: -(width / scale - this.image.width) / 2,
      y: -(height / scale - this.image.height) / 2,
    };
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

  /** The grid cell under a canvas point (CSS pixels). */
  cellAt(px, py) {
    const mx = this.view.x + px / this.view.scale;
    const my = this.view.y + py / this.view.scale;
    const g = this.grid;
    return { x: Math.floor((mx - g.offsetX) / g.size), y: Math.floor((my - g.offsetY) / g.size) };
  }

  pointerDown(e) {
    this.drag = { sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y };
  }

  pointerMove(e) {
    if (!this.drag) return;
    const s = this.view.scale;
    this.view.x = this.drag.vx - (e.clientX - this.drag.sx) / s;
    this.view.y = this.drag.vy - (e.clientY - this.drag.sy) / s;
    this.changed();
  }

  wheel(e) {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const before = { x: this.view.x + px / this.view.scale, y: this.view.y + py / this.view.scale };
    const scale = Math.min(8, Math.max(0.05, this.view.scale * Math.exp(-e.deltaY * 0.0015)));
    this.view = { scale, x: before.x - px / scale, y: before.y - py / scale };
    this.changed();
  }

  changed() {
    this.invalidate();
    this.onView?.({ ...this.view });
  }

  loop() {
    this.frame = requestAnimationFrame(() => this.loop());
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
    if (!this.image) return;
    const { x, y, scale } = this.view;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, -x * scale * dpr, -y * scale * dpr);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.image, 0, 0);
    this.drawGrid(scale * dpr);
    this.drawTokens();
  }

  drawGrid(pxScale) {
    const g = this.grid;
    if (!g.show || g.size < 2) return;
    const { ctx } = this;
    const w = this.image.width, h = this.image.height;
    ctx.save();
    ctx.globalAlpha = g.opacity;
    ctx.strokeStyle = g.color;
    ctx.lineWidth = 1 / pxScale;
    ctx.beginPath();
    const x0 = ((g.offsetX % g.size) + g.size) % g.size;
    const y0 = ((g.offsetY % g.size) + g.size) % g.size;
    for (let gx = x0; gx <= w; gx += g.size) { ctx.moveTo(gx, 0); ctx.lineTo(gx, h); }
    for (let gy = y0; gy <= h; gy += g.size) { ctx.moveTo(0, gy); ctx.lineTo(w, gy); }
    ctx.stroke();
    ctx.restore();
  }

  drawTokens() {
    const { ctx } = this;
    const g = this.grid;
    for (const t of this.tokens) {
      const n = t.size ?? 1;
      const cx = g.offsetX + (t.x + n / 2) * g.size;
      const cy = g.offsetY + (t.y + n / 2) * g.size;
      const r = (n * g.size) / 2 - 3;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = t.color ?? '#6aa8e8';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#111';
      ctx.stroke();
      if (t.label) {
        ctx.font = `600 ${Math.max(10, g.size * 0.28)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#111';
        ctx.fillText(t.label.slice(0, 2).toUpperCase(), cx, cy);
      }
    }
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    for (const off of this.listeners) off();
    this.listeners = [];
  }
}
