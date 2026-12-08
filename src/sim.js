// CPU cloud simulation on a coarse voxel grid.
// Fields: density, wetness (water load), velocity (cells/s).
// Fine detail is added on the GPU by noise erosion; this grid carries the "physics".
import { fbm3, valueNoise3 } from './noise.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// A trail of ten cloud islands, the pink home cloud first. From the blue cloud the trail forks: one branch
// heads east (turquoise, mint, coral, sky), the other south (lemon, peach, lavender), and both can meet at
// lilac. Gaps are ~8-11 units of open sky for the player to bridge. Three clouds float higher (Y) than the
// others, so a level path can't reach them: you have to build up with Billow first.
// R: footprint radius scale, H: height scale, Y: how high its base floats, col: cloud colour (linear albedo).
export const ISLANDS = [
  { name: 'pink', x: 0, z: 0, R: 12, H: 7.5, Y: 0, seed: 1, col: [1.0, 0.56, 0.8] },
  { name: 'blue', x: 25, z: -6, R: 7.5, H: 6.0, Y: 0, seed: 5, col: [0.36, 0.58, 1.0] },
  { name: 'turquoise', x: 45, z: 2, R: 7, H: 5.6, Y: 4.6, seed: 9, col: [0.36, 0.92, 0.84] },
  { name: 'mint', x: 62, z: -10, R: 7, H: 6.0, Y: 0.4, seed: 13, col: [0.5, 1.0, 0.62] },
  { name: 'lemon', x: 25, z: -27, R: 7.5, H: 6.4, Y: 0, seed: 17, col: [1.0, 0.9, 0.42] },
  { name: 'peach', x: 8, z: -40, R: 7, H: 5.6, Y: 5.0, seed: 21, col: [1.0, 0.66, 0.46] },
  { name: 'lavender', x: -10, z: -28, R: 7.5, H: 6.4, Y: 0.6, seed: 25, col: [0.68, 0.55, 1.0] },
  { name: 'coral', x: 60, z: -32, R: 7, H: 6.0, Y: 1.2, seed: 29, col: [1.0, 0.48, 0.5] },
  { name: 'sky', x: 42, z: -44, R: 7.5, H: 5.6, Y: 5.4, seed: 33, col: [0.5, 0.86, 1.0] },
  { name: 'lilac', x: 24, z: -54, R: 8, H: 7.0, Y: 1.0, seed: 37, col: [0.92, 0.58, 1.0] },
];

export class CloudSim {
  constructor(nx = 64, ny = 20, nz = 64, cell = 0.375, min = null) {
    Object.assign(this, { nx, ny, nz, cell });
    const n = (this.n = nx * ny * nz), nc = nx * nz;
    this.dens = new Float32Array(n);
    this.wet = new Float32Array(n);
    this.base = new Float32Array(n);
    this.vx = new Float32Array(n); this.vy = new Float32Array(n); this.vz = new Float32Array(n);
    this.d2 = new Float32Array(n); this.w2 = new Float32Array(n);
    this.vx2 = new Float32Array(n); this.vy2 = new Float32Array(n); this.vz2 = new Float32Array(n);
    this.colRain = new Float32Array(nc);
    this.colBase = new Int16Array(nc);
    this.colTop = new Int16Array(nc).fill(-1);
    this.bytes = new Uint8Array(n * 2);
    // per-column maps for the GPU: cloud colour, and occupancy (r: any cloud nearby, g: top height)
    this.tintBytes = new Uint8Array(nc * 4);
    this.occBytes = new Uint8Array(nc * 2);
    this.islandOf = new Int8Array(nc).fill(-1); // which island a column belongs to (for the critters)
    // the high layer: new clouds the critters conjure up float above everything else, with their own
    // colours and island ids (a column can hold a low island and a high one)
    this.highSplit = 9.8;
    this.tintHigh = new Uint8Array(nc * 4);
    this.islandOfHigh = new Int16Array(nc).fill(-1);
    this.fast = new Float32Array(nc); // seconds of fast regrowth left (a new cloud puffing into shape)
    this.fastDelay = new Float32Array(nc); // ...starting after this delay (so it grows outward from a point)
    // puzzle bits: storm-cocoon shell cells (can't be stood on), warm-air columns (clouds fizzle away),
    // and columns the critters may not walk on (e.g. frozen ice)
    this.shell = new Uint8Array(n);
    this.warm = new Uint8Array(nc);
    this.noWalk = new Uint8Array(nc);
    this.rainHold = new Uint8Array(nc); // columns of a cloud that, once soaked, keeps raining a long while (a puzzle)
    // per-column bookkeeping so empty sky costs almost nothing
    this.colMax = new Float32Array(nc).fill(1);
    this.baseMax = new Float32Array(nc);
    // box of cells with moving air: advection/spill only work inside it (inclusive bounds, empty when x0 > x1)
    this.box = [1, 0, 1, 0, 1, 0];
    this.size = [nx * cell, ny * cell, nz * cell];
    this.min = min ? [...min] : [-this.size[0] / 2, 0, -this.size[2] / 2];
    // outer rim of the grid: cloud drifting here slowly evaporates, so it never piles up against a wall
    this.edgeK = new Float32Array(nc);
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const e = Math.min(x + 0.5, nx - x - 0.5, z + 0.5, nz - z - 0.5) * cell; // world units to the nearest side
      this.edgeK[x + nx * z] = 1 - smooth(0.4, 3.0, e);
    }
    this.moving = false;
    this.totalRain = 0;
    this.dirtyZ = [0, nz - 1]; // z-slices whose bytes changed since the last upload
    this.generate();
  }

  idx(x, y, z) { return x + this.nx * (y + this.ny * z); }

  // grow the moving-air box to include this cell range (plus a margin), clamped to the grid
  touch(x0, x1, y0, y1, z0, z1, m = 2) {
    const b = this.box, { nx, ny, nz } = this;
    x0 = Math.max(0, Math.floor(x0) - m); x1 = Math.min(nx - 1, Math.ceil(x1) + m);
    y0 = Math.max(0, Math.floor(y0) - m); y1 = Math.min(ny - 1, Math.ceil(y1) + m);
    z0 = Math.max(0, Math.floor(z0) - m); z1 = Math.min(nz - 1, Math.ceil(z1) + m);
    if (b[0] > b[1]) { b[0] = x0; b[1] = x1; b[2] = y0; b[3] = y1; b[4] = z0; b[5] = z1; return; }
    b[0] = Math.min(b[0], x0); b[1] = Math.max(b[1], x1); b[2] = Math.min(b[2], y0);
    b[3] = Math.max(b[3], y1); b[4] = Math.min(b[4], z0); b[5] = Math.max(b[5], z1);
  }

  // density of one island's shape at a world point
  static islandDensity(isl, wx, wy, wz) {
    const dist = Math.hypot(wx - isl.x, wz - isl.z);
    const edge = 1 - smooth(0.66, 0.9, dist / isl.R);
    if (edge <= 0) return 0;
    const px = wx + 18, py = wy, pz = wz + 18;
    const h = (wy - isl.Y) / isl.H;
    const t1 = fbm3(px * 0.09, 0, pz * 0.09, 3, isl.seed);
    const t2 = valueNoise3(px * 0.22, 7.3, pz * 0.22, isl.seed + 9);
    const top = 0.2 + 0.62 * Math.pow(t1, 1.3) + 0.26 * t2 * t2;
    const lumps = fbm3(px * 0.28, py * 0.28, pz * 0.28, 3, isl.seed + 3);
    let di = (top - h) * 3.2 + (lumps - 0.5) * 1.1;
    di *= smooth(0.04, 0.2, h + (lumps - 0.5) * 0.12);
    return clamp(di, 0, 1) * edge;
  }

  // a brand-new cloud in the high layer (conjured by the critters): its shape, colour and id, puffing into place
  addIsland(isl, id, origin = null) {
    const { nx, ny, nz, cell, base, base0, baseMax, baseMax0, colMax, tintHigh, islandOfHigh, fast } = this;
    const r = isl.R + 1, gx0 = Math.max(0, Math.floor((isl.x - r - this.min[0]) / cell)), gx1 = Math.min(nx - 1, Math.ceil((isl.x + r - this.min[0]) / cell));
    const gz0 = Math.max(0, Math.floor((isl.z - r - this.min[2]) / cell)), gz1 = Math.min(nz - 1, Math.ceil((isl.z + r - this.min[2]) / cell));
    for (let z = gz0; z <= gz1; z++) for (let x = gx0; x <= gx1; x++) {
      const c = x + nx * z;
      const wx = this.min[0] + (x + 0.5) * cell, wz = this.min[2] + (z + 0.5) * cell;
      let any = 0;
      for (let y = 0; y < ny; y++) {
        const wy = this.min[1] + (y + 0.5) * cell;
        if (wy < isl.Y - 0.5) continue;
        const d = CloudSim.islandDensity(isl, wx, wy, wz);
        if (d <= 0) continue;
        const i = x + nx * (y + ny * z);
        if (d > base[i]) { base[i] = d; if (base0) base0[i] = Math.max(base0[i], d); }
        any = Math.max(any, d);
      }
      if (any > 0) {
        baseMax[c] = Math.max(baseMax[c], any);
        if (baseMax0) baseMax0[c] = Math.max(baseMax0[c], any);
        colMax[c] = 1;
        const delay = origin ? (Math.hypot(wx - origin.x, wz - origin.z) / isl.R) * 1.8 : 0;
        this.fastDelay[c] = delay;
        fast[c] = 5 + delay;
      }
      const dist = Math.hypot(wx - isl.x, wz - isl.z);
      const w = smooth(isl.R + 3, isl.R * 0.6, dist);
      if (w > 0) {
        const o = c * 4, a = tintHigh[o + 3] / 255;
        const na = Math.max(a, w);
        for (let k = 0; k < 3; k++) tintHigh[o + k] = Math.min(255, ((tintHigh[o + k] / 255) * a * (1 - w) + isl.col[k] * w) / Math.max(1e-3, a * (1 - w) + w) * 255);
        tintHigh[o + 3] = na * 255;
      }
      if (dist < isl.R * 0.8) islandOfHigh[c] = id;
    }
    this.tintHighDirty = true;
  }

  generate() {
    const { nx, ny, nz, cell, base, baseMax, tintBytes, islandOf } = this;
    baseMax.fill(0);
    // colour map + island membership, per column
    const pink = ISLANDS[0].col;
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const wx = this.min[0] + (x + 0.5) * cell, wz = this.min[2] + (z + 0.5) * cell;
      let r = pink[0] * 0.05, g = pink[1] * 0.05, b = pink[2] * 0.05, wsum = 0.05;
      ISLANDS.forEach((isl, k) => {
        const dist = Math.hypot(wx - isl.x, wz - isl.z);
        // each colour reaches a little past its island, so bridges fade from one colour to the next
        const w = smooth(isl.R + 9, isl.R * 0.6, dist);
        r += isl.col[0] * w; g += isl.col[1] * w; b += isl.col[2] * w; wsum += w;
        if (dist < isl.R * 0.8) islandOf[x + nx * z] = k;
      });
      const o = (x + nx * z) * 4;
      tintBytes[o] = Math.min(255, (r / wsum) * 255); tintBytes[o + 1] = Math.min(255, (g / wsum) * 255);
      tintBytes[o + 2] = Math.min(255, (b / wsum) * 255); tintBytes[o + 3] = 255;
    }
    // cloud shapes
    let i = 0;
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) {
      const wx = this.min[0] + (x + 0.5) * cell, wy = this.min[1] + (y + 0.5) * cell, wz = this.min[2] + (z + 0.5) * cell;
      let d = 0;
      for (const isl of ISLANDS) d = Math.max(d, CloudSim.islandDensity(isl, wx, wy, wz));
      base[i] = d;
      const c = x + nx * z;
      if (d > baseMax[c]) baseMax[c] = d;
    }
    this.base0 = base.slice(); this.baseMax0 = baseMax.slice();
    this.reset();
  }

  // bake extra shapes (puzzles) into the cloud the world regrows toward
  commitBase() {
    const { nx, ny, nz, base, baseMax } = this;
    baseMax.fill(0);
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const d = base[x + nx * (y + ny * z)], c = x + nx * z;
      if (d > baseMax[c]) baseMax[c] = d;
    }
    this.base0 = base.slice(); this.baseMax0 = baseMax.slice();
    this.reset();
  }

  reset() {
    if (this.base0) { this.base.set(this.base0); this.baseMax.set(this.baseMax0); } // painted paths go too
    this.colMax.fill(1);
    this.dens.set(this.base);
    this.wet.fill(0);
    this.vx.fill(0); this.vy.fill(0); this.vz.fill(0);
    this.moving = false;
    this.box = [1, 0, 1, 0, 1, 0];
  }

  // world -> grid index space (cell centers at integers)
  toGrid(p) {
    return [(p[0] - this.min[0]) / this.cell - 0.5, (p[1] - this.min[1]) / this.cell - 0.5, (p[2] - this.min[2]) / this.cell - 0.5];
  }
  toWorld(g) {
    return [this.min[0] + (g[0] + 0.5) * this.cell, this.min[1] + (g[1] + 0.5) * this.cell, this.min[2] + (g[2] + 0.5) * this.cell];
  }

  // March a ray through the grid, return first point with density > thresh.
  hitTest(o, d, thresh = 0.3) {
    const { nx, ny, nz } = this;
    const g = this.toGrid(o);
    // ray-box in grid space
    let tn = 0, tf = 1e9;
    const lo = [-0.5, -0.5, -0.5], hi = [nx - 0.5, ny - 0.5, nz - 0.5];
    for (let a = 0; a < 3; a++) {
      if (Math.abs(d[a]) < 1e-8) { if (g[a] < lo[a] || g[a] > hi[a]) return null; continue; }
      let t0 = (lo[a] - g[a]) / d[a], t1 = (hi[a] - g[a]) / d[a];
      if (t0 > t1) [t0, t1] = [t1, t0];
      tn = Math.max(tn, t0); tf = Math.min(tf, t1);
    }
    if (tf <= tn) return null;
    for (let t = tn; t < tf; t += 0.4) {
      const x = Math.round(g[0] + d[0] * t), y = Math.round(g[1] + d[1] * t), z = Math.round(g[2] + d[2] * t);
      if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
      if (this.dens[this.idx(x, y, z)] > thresh) {
        return { grid: [g[0] + d[0] * t, g[1] + d[1] * t, g[2] + d[2] * t], dist: t * this.cell };
      }
    }
    return null;
  }

  // ---------- tools ----------

  // Air jet along a ray. radius/strength in world units.
  blow(o, d, radius, strength, removal, spread, dt, maxLen = 30) {
    const { nx, ny, nz, cell, dens, wet, vx, vy, vz } = this;
    const g = this.toGrid(o);
    const r0 = radius / cell;
    const acc = (strength / cell) * dt;
    const tMax = maxLen / cell, rMax = r0 + tMax * spread + 1;
    const ex = [g[0], g[0] + d[0] * tMax], ey = [g[1], g[1] + d[1] * tMax], ez = [g[2], g[2] + d[2] * tMax];
    const X0 = Math.max(0, Math.floor(Math.min(...ex) - rMax)), X1 = Math.min(nx - 1, Math.ceil(Math.max(...ex) + rMax));
    const Y0 = Math.max(0, Math.floor(Math.min(...ey) - rMax)), Y1 = Math.min(ny - 1, Math.ceil(Math.max(...ey) + rMax));
    const Z0 = Math.max(0, Math.floor(Math.min(...ez) - rMax)), Z1 = Math.min(nz - 1, Math.ceil(Math.max(...ez) + rMax));
    let bx0 = nx, bx1 = -1, by0 = ny, by1 = -1, bz0 = nz, bz1 = -1;
    for (let z = Z0; z <= Z1; z++) for (let y = Y0; y <= Y1; y++) {
      const ry = y - g[1], rz = z - g[2];
      let i = X0 + nx * (y + ny * z);
      for (let x = X0; x <= X1; x++, i++) {
        const rx = x - g[0];
        const t = rx * d[0] + ry * d[1] + rz * d[2];
        if (t <= 0 || t > tMax) continue;
        const rr = r0 + t * spread;
        const p2 = rx * rx + ry * ry + rz * rz - t * t;
        const R2 = rr * rr;
        if (p2 >= R2) continue;
        const f = 1 - p2 / R2;
        const ff = f * f;
        vx[i] += d[0] * acc * ff; vy[i] += d[1] * acc * ff; vz[i] += d[2] * acc * ff;
        // radial push so holes widen / billow at the rim
        const pl = Math.sqrt(p2) + 1e-4;
        const rad = acc * 0.18 * f / pl;
        vx[i] += (rx - d[0] * t) * rad; vy[i] += (ry - d[1] * t) * rad; vz[i] += (rz - d[2] * t) * rad;
        const k = 1 - Math.min(0.9, removal * ff * dt);
        dens[i] *= k; wet[i] *= k;
        if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
        if (z < bz0) bz0 = z; if (z > bz1) bz1 = z;
      }
    }
    if (bx1 >= 0) { this.touch(bx0, bx1, by0, by1, bz0, bz1); this.moving = true; }
  }

  // Spherical brush helper
  brush(center, radius, fn) {
    const { nx, ny, nz } = this;
    const r = radius / this.cell, r2 = r * r;
    const x0 = Math.max(0, Math.floor(center[0] - r)), x1 = Math.min(nx - 1, Math.ceil(center[0] + r));
    const y0 = Math.max(0, Math.floor(center[1] - r)), y1 = Math.min(ny - 1, Math.ceil(center[1] + r));
    const z0 = Math.max(0, Math.floor(center[2] - r)), z1 = Math.min(nz - 1, Math.ceil(center[2] + r));
    if (x0 > x1 || y0 > y1 || z0 > z1) return;
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) this.colMax[x + nx * z] = 1;
    this.touch(x0, x1, y0, y1, z0, z1);
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = x - center[0], dy = y - center[1], dz = z - center[2];
      const q = (dx * dx + dy * dy + dz * dz) / r2;
      if (q >= 1) continue;
      const f = (1 - q) * (1 - q);
      fn(this.idx(x, y, z), f, x, y, z);
    }
  }

  condense(center, radius, dt, time) {
    const { dens, vy } = this;
    this.brush(center, radius, (i, f, x, y, z) => {
      const n = valueNoise3(x * 0.45 + time * 0.7, y * 0.45, z * 0.45 - time * 0.3, 42);
      dens[i] = Math.min(1.6, dens[i] + 1.8 * dt * f * (0.15 + 1.3 * n * n));
      if (f > 0.3) this.shell[i] = 0;
      vy[i] += 3.0 * f * dt / this.cell;
    });
    this.moving = true;
  }

  // a small still puff (a critter's sneeze): adds density with no updraft
  puff(center, radius, amt) {
    const { dens } = this;
    this.brush(center, radius, (i, f) => { dens[i] = Math.min(1.2, dens[i] + amt * f); });
  }

  // Path brush: a level, flat-topped slab of cloud (no updraft, so it stays put and stays flat).
  // center in grid coords (top of the slab), radius/thick in world units.
  // Painted paths also become part of the shape the cloud regrows toward, so footprints and gusts heal.
  paintSlab(center, radius, thick, dt) {
    const { nx, ny, nz, dens, base, colMax, baseMax } = this;
    const r = radius / this.cell, th = thick / this.cell;
    const x0 = Math.max(0, Math.floor(center[0] - r)), x1 = Math.min(nx - 1, Math.ceil(center[0] + r));
    const y0 = Math.max(0, Math.floor(center[1] - th)), y1 = Math.min(ny - 1, Math.ceil(center[1] + 1));
    const z0 = Math.max(0, Math.floor(center[2] - r)), z1 = Math.min(nz - 1, Math.ceil(center[2] + r));
    const k = Math.min(1, dt * 7);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const dx = x - center[0], dz = z - center[2];
      const q = (dx * dx + dz * dz) / (r * r);
      if (q >= 1) continue;
      colMax[x + nx * z] = 1;
      const across = 1 - q * q;
      for (let y = y0; y <= y1; y++) {
        // lumpy top and underside so it reads as cloud, not a pipe
        const lump = valueNoise3(x * 0.33, 3.1, z * 0.33, 91) - 0.5;
        const ty = (y - center[1] - lump * th * 0.7) / th; // 0 at the top, -1 at the bottom
        const vert = ty > 0 ? 1 - Math.min(1, ty * 1.6) : 1 - ty * ty;
        if (vert <= 0) continue;
        const n = valueNoise3(x * 0.55, y * 0.55, z * 0.55, 77);
        const target = Math.min(1.05, across * vert * (0.6 + 0.8 * n) * 1.3);
        const i = x + nx * (y + ny * z);
        if (dens[i] < target) dens[i] += (target - dens[i]) * k;
        if (target > 0.3) this.shell[i] = 0; // a painted path is ordinary cloud, even inside a storm shell
        const b = Math.min(dens[i], target) * 0.95;
        if (!this.warm[x + nx * z] && base[i] < b) { base[i] = b; if (b > baseMax[x + nx * z]) baseMax[x + nx * z] = b; }
      }
    }
  }

  soak(center, radius, dt) {
    const { dens, wet } = this;
    this.brush(center, radius * 1.3, (i, f) => {
      if (dens[i] > 0.02) wet[i] = Math.min(1, wet[i] + 1.6 * dt * f);
    });
  }

  // A soft footprint: thin the fluff in a small bowl and shove it outward and down, so a rim puffs up.
  dent(center, radius, amt) {
    const { nx, ny, nz, dens, vx, vy, vz } = this;
    const rc = radius / this.cell;
    // on thin cloud (a painted path, a wisp) footprints stay shallow so they don't punch straight through
    const cx = Math.round(center[0]), cz = Math.round(center[2]), cy = Math.round(center[1]);
    if (cx >= 0 && cz >= 0 && cx < nx && cz < nz) {
      let solid = 0;
      for (let y = Math.max(0, cy - 5); y <= Math.min(ny - 1, cy); y++) if (dens[cx + nx * (y + ny * cz)] > 0.4) solid++;
      if (solid < 4) amt *= 0.3;
    }
    this.brush(center, radius * 1.8, (i, f, x, y, z) => {
      const dx = x - center[0], dy = y - center[1], dz = z - center[2];
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz) / rc;
      if (r < 1) dens[i] *= 1 - 0.45 * amt * (1 - r * r);
      const h = Math.sqrt(dx * dx + dz * dz) + 0.5;
      const push = amt * 5 * f;
      vx[i] += (dx / h) * push; vz[i] += (dz / h) * push; vy[i] -= push * 0.7;
    });
    this.moving = true;
  }

  zap(center, radius) {
    const { dens, wet } = this;
    this.brush(center, radius, (i, f) => {
      dens[i] *= 1 - 0.55 * f;
      wet[i] = Math.min(1, wet[i] + 0.25 * f);
    });
  }

  // ---------- simulation ----------

  advect(dt) {
    const { nx, ny, nz, dens, wet, vx, vy, vz, d2, w2, vx2, vy2, vz2 } = this;
    const [X0, X1, Y0, Y1, Z0, Z1] = this.box;
    const sxy = nx * ny;
    const decay = Math.exp(-2.6 * dt);
    let maxV = 0;
    let bx0 = nx, bx1 = -1, by0 = ny, by1 = -1, bz0 = nz, bz1 = -1;
    for (let z = Z0; z <= Z1; z++) for (let y = Y0; y <= Y1; y++) {
      let i = X0 + nx * (y + ny * z);
      for (let x = X0; x <= X1; x++, i++) {
        const ux = vx[i], uy = vy[i], uz = vz[i];
        const sp = ux * ux + uy * uy + uz * uz;
        if (sp < 0.0025) {
          d2[i] = dens[i]; w2[i] = wet[i]; vx2[i] = 0; vy2[i] = 0; vz2[i] = 0;
          continue;
        }
        if (sp > maxV) maxV = sp;
        if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
        if (z < bz0) bz0 = z; if (z > bz1) bz1 = z;
        const px = x - ux * dt, py = y - uy * dt, pz = z - uz * dt;
        if (px < 0 || py < 0 || pz < 0 || px > nx - 1 || py > ny - 1 || pz > nz - 1) {
          // pulled from outside the volume: clear air
          d2[i] = 0; w2[i] = 0;
          vx2[i] = ux * decay; vy2[i] = uy * decay; vz2[i] = uz * decay;
          continue;
        }
        const x0 = px | 0, y0 = py | 0, z0 = pz | 0;
        const fx = px - x0, fy = py - y0, fz = pz - z0;
        const ox = x0 < nx - 1 ? 1 : 0, oy = y0 < ny - 1 ? nx : 0, oz = z0 < nz - 1 ? sxy : 0;
        const a = x0 + nx * (y0 + ny * z0);
        const b = a + ox, c = a + oy, e = c + ox, g = a + oz, h = g + ox, k = g + oy, l = k + ox;
        const w000 = (1 - fx) * (1 - fy) * (1 - fz), w100 = fx * (1 - fy) * (1 - fz);
        const w010 = (1 - fx) * fy * (1 - fz), w110 = fx * fy * (1 - fz);
        const w001 = (1 - fx) * (1 - fy) * fz, w101 = fx * (1 - fy) * fz;
        const w011 = (1 - fx) * fy * fz, w111 = fx * fy * fz;
        d2[i] = dens[a] * w000 + dens[b] * w100 + dens[c] * w010 + dens[e] * w110 + dens[g] * w001 + dens[h] * w101 + dens[k] * w011 + dens[l] * w111;
        w2[i] = wet[a] * w000 + wet[b] * w100 + wet[c] * w010 + wet[e] * w110 + wet[g] * w001 + wet[h] * w101 + wet[k] * w011 + wet[l] * w111;
        vx2[i] = decay * (vx[a] * w000 + vx[b] * w100 + vx[c] * w010 + vx[e] * w110 + vx[g] * w001 + vx[h] * w101 + vx[k] * w011 + vx[l] * w111);
        vy2[i] = decay * (vy[a] * w000 + vy[b] * w100 + vy[c] * w010 + vy[e] * w110 + vy[g] * w001 + vy[h] * w101 + vy[k] * w011 + vy[l] * w111);
        vz2[i] = decay * (vz[a] * w000 + vz[b] * w100 + vz[c] * w010 + vz[e] * w110 + vz[g] * w001 + vz[h] * w101 + vz[k] * w011 + vz[l] * w111);
      }
    }
    // copy the box back (cells outside it never changed)
    for (let z = Z0; z <= Z1; z++) for (let y = Y0; y <= Y1; y++) {
      const i0 = X0 + nx * (y + ny * z), i1 = i0 + (X1 - X0) + 1;
      dens.set(d2.subarray(i0, i1), i0); wet.set(w2.subarray(i0, i1), i0);
      vx.set(vx2.subarray(i0, i1), i0); vy.set(vy2.subarray(i0, i1), i0); vz.set(vz2.subarray(i0, i1), i0);
    }
    for (let z = Z0; z <= Z1; z++) for (let x = X0; x <= X1; x++) this.colMax[x + nx * z] = 1;
    this.moving = maxV > 0;
    const old = this.box.slice();
    this.box = [1, 0, 1, 0, 1, 0];
    if (this.moving) this.touch(bx0, bx1, by0, by1, bz0, bz1);
    return old;
  }

  // Compressed puff → spill excess into neighbours so pushed cloud bulges instead of piling up.
  spill(box) {
    const { nx, ny, nz, dens } = this;
    const sxy = nx * ny;
    const [X0, X1, Y0, Y1, Z0, Z1] = box;
    for (let z = Z0; z <= Z1; z++) for (let y = Y0; y <= Y1; y++) {
      let i = X0 + nx * (y + ny * z);
      for (let x = X0; x <= X1; x++, i++) {
        const d = dens[i];
        if (d <= 1) continue;
        const e = (d - 1) / 6;
        dens[i] = 1;
        if (x > 0) dens[i - 1] += e; if (x < nx - 1) dens[i + 1] += e;
        if (y > 0) dens[i - nx] += e * 0.6; if (y < ny - 1) dens[i + nx] += e * 1.4;
        if (z > 0) dens[i - sxy] += e; if (z < nz - 1) dens[i + sxy] += e;
      }
    }
  }

  // per-column occupancy for the raymarcher, dilated so it never skips past a cloud's edge
  packOccupancy() {
    const { nx, nz, colTop, occBytes } = this;
    const tmp = this._occTmp || (this._occTmp = new Int16Array(nx * nz));
    const R = 2;
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      let m = -1;
      for (let k = Math.max(0, x - R); k <= Math.min(nx - 1, x + R); k++) m = Math.max(m, colTop[k + nx * z]);
      tmp[x + nx * z] = m;
    }
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      let m = -1;
      for (let k = Math.max(0, z - R); k <= Math.min(nz - 1, z + R); k++) m = Math.max(m, tmp[x + nx * k]);
      const o = (x + nx * z) * 2;
      occBytes[o] = m >= 0 ? 255 : 0;
      occBytes[o + 1] = m >= 0 ? Math.min(255, ((m + 2) / this.ny) * 255) : 0;
    }
  }

  // weather: { wetTarget, wetRate, regrow }
  step(dt, weather) {
    if (this.moving && this.box[0] <= this.box[1]) {
      const box = this.advect(dt);
      this.spill(box);
    } else {
      this.moving = false;
    }
    const { nx, ny, nz, dens, wet, base, colRain, colBase, colTop, bytes, edgeK, colMax, baseMax } = this;
    const { wetTarget, wetRate, regrow } = weather;
    const sxy = nx * ny;
    let total = 0;
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const ci = x + nx * z;
      // nothing here and nothing to regrow: skip (new cloud only arrives via tools/advection, which mark columns)
      if (colMax[ci] < 1e-4 && baseMax[ci] < 1e-4) {
        // just emptied: clear its bytes once
        if (colTop[ci] >= 0) {
          for (let y = 0, j = x + sxy * z; y < ny; y++, j += nx) { bytes[j * 2] = 0; bytes[j * 2 + 1] = 0; }
          if (z < this.dirtyZ[0]) this.dirtyZ[0] = z; if (z > this.dirtyZ[1]) this.dirtyZ[1] = z;
        }
        colRain[ci] = 0; colBase[ci] = -1; colTop[ci] = -1; continue;
      }
      let rain = 0, cb = -1, top = -1, mx = 0;
      let i = x + sxy * z;
      const evap = 1 - Math.min(1, edgeK[ci] * 1.4 * dt);
      let fastK = 1;
      if (this.fast[ci] > 0) {
        this.fast[ci] -= dt;
        if (this.fastDelay[ci] > 0) { this.fastDelay[ci] -= dt; fastK = 0; } else fastK = 40;
      }
      // warm air (a puzzle) burns off cloud in its columns, but only up to warmTop
      const evapW = this.warm[ci] ? 1 - Math.min(1, (edgeK[ci] * 1.4 + 2.2) * dt) : evap;
      const warmY = this.warm[ci] ? Math.floor(((this.warmTop ?? 99) - this.min[1]) / this.cell) : -1;
      let changed = false;
      const hold = this.rainHold[ci] ? 0.18 : 1; // slow to dry out, slow to rain itself away
      for (let y = 0; y < ny; y++, i += nx) {
        let d = dens[i], w = wet[i];
        const b = base[i];
        if (d < b) d += (b - d) * Math.min(1, regrow * dt * (this.shell[i] ? 0.22 : 1) * fastK); // storm shells heal slowly
        d *= y < warmY ? evapW : evap;
        if (d > 0.03) w += (wetTarget - w) * wetRate * dt * hold;
        else w *= 1 - Math.min(1, 2 * dt);
        if (w > 0.38 && d > 0.05) {
          const p = (w - 0.38) * Math.min(1, d * 2);
          d -= p * 0.06 * dt * hold;
          w -= p * 0.1 * dt * hold;
          rain += p;
        }
        if (d < 0) d = 0; else if (d > 1.6) d = 1.6;
        if (w < 0) w = 0; else if (w > 1) w = 1;
        dens[i] = d; wet[i] = w;
        if (d > mx) mx = d;
        if (d > 0.02) top = y;
        if (cb < 0 && d > 0.3) cb = y;
        const o = i * 2;
        const b0 = d >= 1 ? 255 : (d * 255) | 0, b1 = (w * 255) | 0;
        if (bytes[o] !== b0 || bytes[o + 1] !== b1) { bytes[o] = b0; bytes[o + 1] = b1; changed = true; }
      }
      if (changed) { if (z < this.dirtyZ[0]) this.dirtyZ[0] = z; if (z > this.dirtyZ[1]) this.dirtyZ[1] = z; }
      colMax[ci] = mx;
      colTop[ci] = top;
      colRain[ci] = cb >= 0 ? rain : 0;
      colBase[ci] = cb;
      total += cb >= 0 ? rain : 0;
    }
    this.packOccupancy();
    this.totalRain = total;
  }
}
