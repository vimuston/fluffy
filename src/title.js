// The title, "fluffy", written in the sky with the same voxel cloud as everything else: the word is drawn
// to a canvas, then stamped into the cloud sim as a thick, soft slab that faces the camera. The letters
// puff in one after another, hang there during the intro, then dissolve in drifting clumps.

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const hash = (x, y, z) => { const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453; return s - Math.floor(s); };

export class CloudTitle {
  // center: world point of the word's middle; right: unit horizontal vector along the word;
  // width: world width of the word; col: its colour
  constructor(sim, { center, right, width = 20, col = [1, 0.74, 0.9], text = 'fluffy' }) {
    Object.assign(this, { sim, center, right, width, col, text });
    this.state = 'off';
    this.t = 0;
    this.cells = null;
  }

  async build() {
    try { await document.fonts.load('800 200px Nunito'); } catch { /* fall back to a system rounded face */ }
    const fs = 300, gap = 46, LW = 16; // letter spacing keeps the letters from fusing into one blob of cloud
    const font = `800 ${fs}px Nunito, ui-rounded, "Arial Rounded MT Bold", system-ui, sans-serif`;
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    const chars = [...this.text], adv = chars.map((ch) => probe.measureText(ch).width);
    const mAll = probe.measureText(this.text);
    const asc = mAll.actualBoundingBoxAscent, desc = mAll.actualBoundingBoxDescent;
    const tw = adv.reduce((a, b) => a + b, 0) + gap * (chars.length - 1) + LW;
    const W = Math.ceil(tw + 40), H = Math.ceil(asc + desc + LW + 40);
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.font = font;
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = g.strokeStyle = '#fff';
    g.lineJoin = 'round'; g.lineWidth = LW; // slightly fattened, rounder strokes read better as cloud
    const base = H / 2 + (asc - desc) / 2;
    let px0 = (W - tw) / 2 + LW / 2;
    chars.forEach((ch, k) => { g.strokeText(ch, px0, base); g.fillText(ch, px0, base); px0 += adv[k] + gap; });
    const px = g.getImageData(0, 0, W, H).data;
    const s = this.width / tw; // world units per pixel
    const alpha = (u, v) => { // world-ish (u right, v up) offsets from the centre -> coverage 0..1
      const x = Math.round(W / 2 + u / s), y = Math.round(H / 2 - v / s);
      if (x < 0 || y < 0 || x >= W || y >= H) return 0;
      return px[(x + W * y) * 4 + 3] / 255;
    };

    // stamp: every cell near the word's plane gets a soft coverage sample of the letters
    const { sim } = this, c = sim.cell, C = this.center, R = this.right;
    const F = { x: -R.z, z: R.x }; // depth direction (towards / away from the viewer)
    const halfW = this.width / 2 + 1, halfH = ((asc + desc + LW) * s) / 2 + 1, depth = 2;
    const ext = halfW * Math.abs(R.x) + depth, extZ = halfW * Math.abs(R.z) + depth;
    const g0 = sim.toGrid([C.x - ext, C.y - halfH, C.z - extZ]), g1 = sim.toGrid([C.x + ext, C.y + halfH, C.z + extZ]);
    const lo = (v) => Math.max(0, Math.floor(v)), hi = (v, n) => Math.min(n - 1, Math.ceil(v));
    const cells = [];
    const foot = c * 0.45; // sample across the cell's footprint, so edges come out soft, not stair-stepped
    for (let z = lo(g0[2]); z <= hi(g1[2], sim.nz); z++)
      for (let y = lo(g0[1]); y <= hi(g1[1], sim.ny); y++)
        for (let x = lo(g0[0]); x <= hi(g1[0], sim.nx); x++) {
          const wx = sim.min[0] + (x + 0.5) * c, wy = sim.min[1] + (y + 0.5) * c, wz = sim.min[2] + (z + 0.5) * c;
          const dx = wx - C.x, dz = wz - C.z;
          const u = dx * R.x + dz * R.z, v = wy - C.y, w = dx * F.x + dz * F.z;
          if (Math.abs(u) > halfW || Math.abs(v) > halfH || Math.abs(w) > depth) continue;
          let a = 0;
          for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) a += alpha(u + j * foot, v + k * foot);
          a /= 9;
          if (a < 0.08) continue;
          // thicker through the middle of each stroke, tapering to the edges: puffy, pillowy letters
          const half = 0.35 + 1.0 * a;
          const d = Math.min(1.25, a * 1.5) * smooth(half, half - 0.55, Math.abs(w));
          if (d < 0.04) continue;
          const i = x + sim.nx * (y + sim.ny * z);
          // clumps that dissolve together: a coarse random threshold per ~1.5-unit block
          const clump = hash(Math.floor(wx / 1.5), Math.floor(wy / 1.5), Math.floor(wz / 1.5)) * 0.7 + hash(x, y, z) * 0.3;
          cells.push({ i, col: x + sim.nx * z, d, u: (u + halfW) / (2 * halfW), clump });
        }
    this.cells = cells;
    // the columns it stands in get its colour in the high layer (put back when it has gone)
    this.tint = new Map();
    for (const cl of cells) if (!this.tint.has(cl.col)) this.tint.set(cl.col, sim.tintHigh.slice(cl.col * 4, cl.col * 4 + 4));
    return this;
  }

  show() { if (this.cells) { this.state = 'in'; this.t = 0; this.paint(); } }
  dismiss() { if (this.state === 'in' || this.state === 'hold') { this.state = 'out'; this.t = 0; } }
  get visible() { return this.state === 'in' || this.state === 'hold' || this.state === 'out'; }

  paint() {
    const th = this.sim.tintHigh;
    for (const [col] of this.tint) {
      th[col * 4] = this.col[0] * 255; th[col * 4 + 1] = this.col[1] * 255; th[col * 4 + 2] = this.col[2] * 255; th[col * 4 + 3] = 255;
    }
    this.sim.tintHighDirty = true;
  }

  update(dt) {
    if (!this.visible) return;
    this.t += dt;
    const { dens, colMax } = this.sim, t = this.t;
    let alive = false;
    for (const cl of this.cells) {
      let f;
      if (this.state === 'out') {
        // clumps go one after another, the word's left side a little first
        const at = cl.clump * 1.8 + cl.u * 0.6;
        f = 1 - smooth(at, at + 0.9, t);
      } else {
        const at = 0.2 + cl.u * 1.3; // letters puff in from left to right
        f = smooth(at, at + 0.7, t) * (1 + 0.15 * Math.sin(Math.min(1, (t - at) / 0.7) * Math.PI));
      }
      if (f > 0.001) alive = true;
      dens[cl.i] = this.state === 'out' ? Math.min(dens[cl.i], cl.d * f) : cl.d * f;
      colMax[cl.col] = 1;
    }
    if (this.state === 'in' && t > 2.4) this.state = 'hold';
    if (this.state === 'out' && !alive) {
      this.state = 'gone';
      for (const cl of this.cells) dens[cl.i] = 0;
      const th = this.sim.tintHigh;
      for (const [col, v] of this.tint) th.set(v, col * 4);
      this.sim.tintHighDirty = true;
    }
  }
}
