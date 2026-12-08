// Small, dependency-free noise helpers + tileable 3D noise texture generation.

export function hash3(x, y, z, seed = 0) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1440662683) + Math.imul(seed, 1013904223)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const fade = (t) => t * t * (3 - 2 * t);
const mod = (a, p) => ((a % p) + p) % p;

// Value noise in [0,1]. Optional integer period for tiling.
export function valueNoise3(x, y, z, seed = 0, period = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = fade(x - xi), fy = fade(y - yi), fz = fade(z - zi);
  let x0 = xi, x1 = xi + 1, y0 = yi, y1 = yi + 1, z0 = zi, z1 = zi + 1;
  if (period) {
    x0 = mod(x0, period); x1 = mod(x1, period);
    y0 = mod(y0, period); y1 = mod(y1, period);
    z0 = mod(z0, period); z1 = mod(z1, period);
  }
  const c000 = hash3(x0, y0, z0, seed), c100 = hash3(x1, y0, z0, seed);
  const c010 = hash3(x0, y1, z0, seed), c110 = hash3(x1, y1, z0, seed);
  const c001 = hash3(x0, y0, z1, seed), c101 = hash3(x1, y0, z1, seed);
  const c011 = hash3(x0, y1, z1, seed), c111 = hash3(x1, y1, z1, seed);
  const a = c000 + (c100 - c000) * fx, b = c010 + (c110 - c010) * fx;
  const c = c001 + (c101 - c001) * fx, d = c011 + (c111 - c011) * fx;
  const e = a + (b - a) * fy, f = c + (d - c) * fy;
  return e + (f - e) * fz;
}

export function fbm3(x, y, z, octaves = 4, seed = 0) {
  let sum = 0, amp = 0.5, norm = 0, f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise3(x * f, y * f, z * f, seed + i * 17);
    norm += amp; amp *= 0.5; f *= 2.03;
  }
  return sum / norm;
}

// Tileable Worley (F1 distance) on a size^3 texture with `freq` cells per tile.
function worleyChannel(out, size, freq, channel, seed) {
  const pts = new Float32Array(freq * freq * freq * 3);
  for (let z = 0; z < freq; z++) for (let y = 0; y < freq; y++) for (let x = 0; x < freq; x++) {
    const i = (x + freq * (y + freq * z)) * 3;
    pts[i] = x + hash3(x, y, z, seed);
    pts[i + 1] = y + hash3(x, y, z, seed + 1);
    pts[i + 2] = z + hash3(x, y, z, seed + 2);
  }
  const s = freq / size;
  let o = 0;
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++, o++) {
    const px = (x + 0.5) * s, py = (y + 0.5) * s, pz = (z + 0.5) * s;
    const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
    let best = 9;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = cx + dx, ny = cy + dy, nz = cz + dz;
      const wx = mod(nx, freq), wy = mod(ny, freq), wz = mod(nz, freq);
      const i = (wx + freq * (wy + freq * wz)) * 3;
      const qx = pts[i] + (nx - wx) - px, qy = pts[i + 1] + (ny - wy) - py, qz = pts[i + 2] + (nz - wz) - pz;
      const d = qx * qx + qy * qy + qz * qz;
      if (d < best) best = d;
    }
    out[o * 4 + channel] = Math.min(255, Math.sqrt(best) * 1.15 * 255) | 0;
  }
}

// RGBA8 tileable noise: R = value fbm (warp), G/B/A = Worley F1 at increasing frequencies.
export function makeNoiseVolume(size = 64) {
  const data = new Uint8Array(size * size * size * 4);
  let o = 0;
  const p = 8;
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++, o++) {
    const fx = (x / size) * p, fy = (y / size) * p, fz = (z / size) * p;
    const v = 0.6 * valueNoise3(fx, fy, fz, 3, p) + 0.4 * valueNoise3(fx * 2, fy * 2, fz * 2, 5, p * 2);
    data[o * 4] = v * 255;
  }
  worleyChannel(data, size, 4, 1, 11);
  worleyChannel(data, size, 8, 2, 23);
  worleyChannel(data, size, 16, 3, 37);
  return data;
}
