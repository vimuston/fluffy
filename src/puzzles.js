// Three cloud puzzles, each solved with a different tool, each hiding a friend:
//  - Storm cocoon (wind): the mint cloud is sealed inside a dark shell of storm cloud that nobody can stand on
//    or walk through. Blow a tunnel through the wall, then lay a path in. The shell slowly regrows.
//  - Rainbow bridge (rain): warm air around the lilac cloud makes any cloud you build there fizzle away.
//    A long cloud floats high over the gap from the lemon cloud. Make it rain, and a rainbow forms beneath
//    wherever the rain is falling: it fades in and out smoothly along its length, and you can walk on it
//    where it's bright.
//  - Frozen cloud (thunder): the lavender cloud is frozen solid, a friend frozen inside. One lightning strike
//    cracks the ice, a second shatters it; it melts back into fluff and the friend thaws and waits for you.
import * as THREE from 'three';
import { ISLANDS } from './sim.js';
import { Creature } from './creature.js';
import { valueNoise3 } from './noise.js';

const isl = (name) => ISLANDS.findIndex((i) => i.name === name);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class Puzzles {
  constructor({ sim, troupe, scene }) {
    this.sim = sim;
    this.troupe = troupe;
    this.scene = scene;
    this.events = [];

    // ---- storm cocoon around mint ----
    const M = ISLANDS[isl('mint')];
    this.cocoon = { k: isl('mint'), c: new THREE.Vector3(M.x, M.Y + 2.4, M.z), r: new THREE.Vector3(M.R + 0.9, 5.4, M.R + 0.9), thick: 1.6 };
    this.buildCocoon();

    // ---- warm air around lilac; a long rain cloud floats over the gap from lemon ----
    const Li = ISLANDS[isl('lilac')], Le = ISLANDS[isl('lemon')];
    this.lilac = isl('lilac');
    const { nx, nz, cell, min, warm } = sim;
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const wx = min[0] + (x + 0.5) * cell, wz = min[2] + (z + 0.5) * cell;
      const d = Math.hypot(wx - Li.x, wz - Li.z);
      if (d > Li.R * 0.92 && d < Li.R + 6.5) warm[x + nx * z] = 1;
    }
    sim.warmTop = 7.4; // the warm air only reaches this high: the rain cloud above it survives
    const dir = new THREE.Vector3(Li.x - Le.x, 0, Li.z - Le.z).normalize();
    this.bridgeA = new THREE.Vector3(Le.x + dir.x * Le.R * 0.62, 0, Le.z + dir.z * Le.R * 0.62);
    this.bridgeB = new THREE.Vector3(Li.x - dir.x * Li.R * 0.55, 0, Li.z - dir.z * Li.R * 0.55);
    this.buildRainCloud();

    // ---- frozen lavender, with a friend frozen inside ----
    const La = ISLANDS[isl('lavender')];
    this.ice = { k: isl('lavender'), x: La.x, z: La.z, r: La.R * 0.95, amt: 1, hits: 0, melt: false };
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const wx = min[0] + (x + 0.5) * cell, wz = min[2] + (z + 0.5) * cell;
      if (Math.hypot(wx - La.x, wz - La.z) < this.ice.r) sim.noWalk[x + nx * z] = 1;
    }
    sim.commitBase();
    this.makeRainbow();
    const top = troupe.leader.surfaceTop(La.x + 0.6, La.z + 0.4) ?? 3;
    const f = new Creature(sim, { color: La.col.slice(), troupe, leader: troupe.leader, pos: new THREE.Vector3(La.x + 0.6, top - 0.12, La.z + 0.4) });
    f.state = 'frozen';
    f.residentOf = this.ice.k;
    f.baseColor = La.col.slice();
    f.yaw = f.yawTo = 0.6;
    this.frozenFriend = f;
    troupe.extras.push(f);

    sim.extraSurface = (x, z) => this.rainbowHeight(x, z);
    this.hinted = new Set();
    // while the group waits at the warm air, they point up at the long cloud and the Rain tool glows
    this.rainMid = new THREE.Vector3((this.bridgeA.x + this.bridgeB.x) / 2, 9.2, (this.bridgeA.z + this.bridgeB.z) / 2);
    troupe.nudgeFor = (k) => (k === this.lilac && !this.bridgeUp() ? this.rainMid : null);
    this.nudgeT = 12; // first reminder comes soon after they arrive
    this.nudgeRain = false;
  }

  // ---------- storm cocoon ----------
  buildCocoon() {
    const { sim } = this, { nx, ny, nz, cell, min, base, shell } = sim;
    const { c, r, thick } = this.cocoon;
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const wx = min[0] + (x + 0.5) * cell, wy = min[1] + (y + 0.5) * cell, wz = min[2] + (z + 0.5) * cell;
      const q = Math.hypot((wx - c.x) / r.x, (wy - c.y) / r.y, (wz - c.z) / r.z);
      // big billows plus smaller lumps, so the shell looks like boiling storm cloud
      const lump = (valueNoise3(wx * 0.32, wy * 0.32, wz * 0.32, 71) - 0.5) * 1.6 + (valueNoise3(wx * 0.9, wy * 0.9, wz * 0.9, 73) - 0.5) * 0.7;
      const dIn = (q - (1 - thick / r.x)) * r.x + lump; // distance into the shell from its inner face
      const dOut = (1 - q) * r.x + lump;
      if (dIn <= 0 || dOut <= 0) continue;
      const v = Math.min(1, Math.min(dIn, dOut) * 1.6) * 1.0;
      const i = x + nx * (y + ny * z);
      if (v > base[i]) base[i] = v;
      if (v > 0.05) shell[i] = 1;
    }
  }

  // ---------- rainbow bridge ----------
  // a long, lumpy cloud floating high over the gap (above the warm air)
  buildRainCloud() {
    const { sim } = this, { nx, ny, nz, cell, min, base } = sim;
    const a = this.bridgeA, b = this.bridgeB;
    const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz;
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const wx = min[0] + (x + 0.5) * cell, wy = min[1] + (y + 0.5) * cell, wz = min[2] + (z + 0.5) * cell;
      const t = ((wx - a.x) * dx + (wz - a.z) * dz) / L2;
      if (t < 0.03 || t > 0.97) continue; // over the gap, not overhanging the clouds either side
      const tt = Math.min(1, Math.max(0, t));
      const side = Math.hypot(wx - (a.x + dx * tt), wz - (a.z + dz * tt));
      const lump = valueNoise3(wx * 0.45, wy * 0.45, wz * 0.45, 81) - 0.5;
      const bulge = valueNoise3(t * 7, 2.3, 0.5, 83); // fat billows and thinner necks along its length
      const along = Math.min(1, Math.min(t - 0.03, 0.97 - t) * 6); // rounded ends
      const cy = 9.0 + bulge * 0.7 + lump * 0.5;
      const q = Math.hypot(side / ((1.2 + 1.3 * bulge) * along + 0.2), (wy - cy) / (0.7 + 0.8 * bulge)) + lump * 0.7;
      if (q >= 1) continue;
      const v = Math.min(1, (1 - q) * 2.2);
      const i = x + nx * (y + ny * z);
      if (v > base[i]) base[i] = v;
      sim.rainHold[x + nx * z] = 1; // once soaked it rains for a good half minute
    }
  }

  // walkable rainbow height under (x, z), only where the rain has made it bright
  rainbowHeight(x, z) {
    const rb = this.rainbow;
    if (!rb) return null;
    const ax = rb.a.x, az = rb.a.z, dx = rb.b.x - ax, dz = rb.b.z - az, L2 = dx * dx + dz * dz;
    const t = ((x - ax) * dx + (z - az) * dz) / L2;
    if (t < -0.02 || t > 1.02) return null;
    const px = ax + dx * t, pz = az + dz * t;
    if (Math.hypot(x - px, z - pz) > 1.05) return null;
    const tt = Math.min(1, Math.max(0, t));
    if (this.presenceAt(tt) < 0.5) return null;
    return rb.ha + (rb.hb - rb.ha) * tt + 4 * rb.peak * tt * (1 - tt);
  }
  // is there a rainbow most of the way across?
  bridgeUp() {
    const P = this.presence;
    if (!P) return false;
    let n = 0;
    for (let i = 0; i < P.length; i++) if (P[i] > 0.5) n++;
    return n > P.length * 0.8;
  }
  presenceAt(u) {
    const P = this.presence, f = u * (P.length - 1), i = Math.min(P.length - 2, Math.floor(f));
    return P[i] + (P[i + 1] - P[i]) * (f - i);
  }

  makeRainbow() {
    const t = this.troupe.leader;
    // the clouds the bridge joins, not the rain cloud floating over them
    const ha = (t.surface(this.bridgeA.x, this.bridgeA.z, this.sim.warmTop) ?? 3) - 0.05;
    const hb = (t.surface(this.bridgeB.x, this.bridgeB.z, this.sim.warmTop) ?? 3) - 0.05;
    const a = this.bridgeA.clone(), b = this.bridgeB.clone(), peak = 1.2;
    // how strongly the rainbow shows along its length (0..1), driven by the rain falling there
    this.presence = new Float32Array(64);
    this.presenceBytes = new Uint8Array(64);
    this.presenceTex = new THREE.DataTexture(this.presenceBytes, 64, 1, THREE.RedFormat, THREE.UnsignedByteType);
    this.presenceTex.minFilter = this.presenceTex.magFilter = THREE.LinearFilter;
    this.presenceTex.needsUpdate = true;
    // a soft, see-through ribbon along the arch: blended spectrum across, feathered sides,
    // tapering and fading in at both ends so it rises out of one cloud and melts into the other
    const N = 120, B = 12, W = 2.3;
    const dir = b.clone().sub(a), len = dir.length();
    dir.normalize();
    const side = new THREE.Vector3(dir.z, 0, -dir.x);
    const pos = [], uv = [], idx = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const y = ha + (hb - ha) * u + 4 * peak * u * (1 - u) + 0.04;
      const taper = 0.55 + 0.45 * Math.sin(Math.PI * u);
      for (let k = 0; k <= B; k++) {
        const w = (k / B - 0.5) * W * taper;
        pos.push(a.x + dir.x * len * u + side.x * w, y, a.z + dir.z * len * u + side.z * w);
        uv.push(u, k / B);
      }
    }
    for (let i = 0; i < N; i++) for (let k = 0; k < B; k++) {
      const v = i * (B + 1) + k;
      idx.push(v, v + B + 1, v + 1, v + 1, v + B + 1, v + B + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPresence: { value: this.presenceTex } },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform float uTime; uniform sampler2D uPresence; varying vec2 vUv;
        void main() {
          float u = vUv.x, v = vUv.y;
          float pres = texture2D(uPresence, vec2(u, 0.5)).r;
          if (pres < 0.005) discard;
          float h = clamp((v - 0.1) / 0.8, 0.0, 1.0) * 0.8; // red .. violet across the visible band
          vec3 col = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
          col = mix(col, vec3(1.0), 0.22);
          float wob = 0.06 * sin(u * 37.0 + uTime * 1.3) + 0.04 * sin(u * 83.0 - uTime * 0.9);
          float edge = smoothstep(0.0, 0.2 + wob, v) * smoothstep(1.0, 0.8 - wob, v);
          float ends = smoothstep(0.0, 0.16, u) * smoothstep(1.0, 0.84, u);
          float shimmer = 1.0 + 0.25 * smoothstep(0.9, 1.0, sin(u * 18.0 - uTime * 2.2));
          float a = 0.72 * edge * ends * smoothstep(0.0, 1.0, pres);
          gl_FragColor = vec4(col * 1.15 * shimmer * a, a);
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const mesh = new THREE.Mesh(geo, mat);
    this.scene.add(mesh);
    this.rainbow = { a, b, ha, hb, peak, mesh };
  }

  // follow the rain falling along the bridge: rainbow fades in where it rains, out where it stops
  updatePresence(dt) {
    const { sim } = this, rb = this.rainbow, P = this.presence, n = P.length;
    const target = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const wx = rb.a.x + (rb.b.x - rb.a.x) * u, wz = rb.a.z + (rb.b.z - rb.a.z) * u;
      const gx = Math.round((wx - sim.min[0]) / sim.cell - 0.5), gz = Math.round((wz - sim.min[2]) / sim.cell - 0.5);
      let rain = 0;
      for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
        const X = gx + dx, Z = gz + dz;
        if (X >= 0 && Z >= 0 && X < sim.nx && Z < sim.nz) rain += sim.colRain[X + sim.nx * Z];
      }
      target[i] = smooth(0.05, 0.6, rain);
    }
    // a little spatial blur so it reads as one continuous band, not segments
    let anyChange = false;
    for (let i = 0; i < n; i++) {
      const t = (target[Math.max(0, i - 2)] + target[Math.max(0, i - 1)] * 2 + target[i] * 3 + target[Math.min(n - 1, i + 1)] * 2 + target[Math.min(n - 1, i + 2)]) / 9;
      const k = t > P[i] ? dt * 1.2 : dt * 0.08; // appears fairly quickly, lingers a good while after the rain stops
      const nv = P[i] + Math.max(-k, Math.min(k, t - P[i]));
      if (Math.abs(nv - P[i]) > 1e-4) anyChange = true;
      P[i] = nv;
      this.presenceBytes[i] = Math.round(nv * 255);
    }
    if (anyChange) this.presenceTex.needsUpdate = true;
  }

  // ---------- frozen cloud ----------
  onZap(p) {
    const ic = this.ice;
    if (ic.melt || Math.hypot(p.x - ic.x, p.z - ic.z) > ic.r + 1.5) return;
    ic.hits++;
    const at = new THREE.Vector3(p.x, p.y, p.z);
    if (ic.hits === 1) {
      ic.amt = 0.7;
      this.events.push({ kind: 'crack', pos: at });
    } else {
      ic.melt = true;
      this.events.push({ kind: 'shatter', pos: at });
    }
  }

  update(dt, time) {
    // once the group has reached lilac, the warm air cools: clouds hold there again, so you can build onward
    if (!this.warmGone && this.troupe.visited.has(this.lilac)) {
      this.warmGone = true;
      this.sim.warm.fill(0);
      this.events.push({ kind: 'hint', text: 'The warm air has cooled. Clouds hold here now.' });
    }
    // rainbow: shows wherever the long cloud above is raining
    this.updatePresence(dt);
    const stuck = this.troupe.waitingFor === this.lilac && !this.bridgeUp() && !this.troupe.visited.has(this.lilac);
    this.nudgeRain = stuck;
    if (stuck) {
      this.nudgeT += dt;
      if (this.nudgeT > 30) {
        this.nudgeT = 0;
        this.events.push({ kind: 'hint', text: 'Fluffy can’t cross the warm air. Pick Rain and soak the long cloud over the gap!' });
      }
    } else this.nudgeT = Math.min(this.nudgeT, 18);
    this.rainbow.mesh.material.uniforms.uTime.value = time;
    // ice: melts after the second strike; the friend thaws
    const ic = this.ice;
    if (ic.melt && ic.amt > 0) {
      ic.amt = Math.max(0, ic.amt - dt / 3.5);
      if (ic.amt === 0) {
        const { nx, nz, cell, min, noWalk } = this.sim;
        for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
          const wx = min[0] + (x + 0.5) * cell, wz = min[2] + (z + 0.5) * cell;
          if (Math.hypot(wx - ic.x, wz - ic.z) < ic.r) noWalk[x + nx * z] = 0;
        }
        const f = this.frozenFriend;
        const waiting = this.troupe.extras.includes(f);
        if (waiting) f.state = 'idle';
        f.resident = waiting;
        f.timer = 0.4;
        f.sqV += 4;
        f.wobble = 0.25; // a big shiver
        f.startAct('yawn');
        this.events.push({ kind: 'sparkle', pos: f.pos.clone().add(new THREE.Vector3(0, 0.4, 0)) });
      }
    }
    const f = this.frozenFriend;
    if (f.baseColor && this.troupe.extras.includes(f)) {
      const icy = [0.78, 0.92, 1.0];
      for (let k = 0; k < 3; k++) f.color[k] = f.baseColor[k] + (icy[k] - f.baseColor[k]) * ic.amt * 0.8;
    }
  }

  // values for the cloud shader
  writeUniforms(u) {
    const c = this.cocoon;
    u.uCocoon.value.set(c.c.x, c.c.y, c.c.z, 1);
    u.uCocoonR.value.copy(c.r);
    u.uIce.value.set(this.ice.x, this.ice.z, this.ice.r, this.ice.amt);
  }

  // first time the view comes near a puzzle, say what it's about
  hintFor(target) {
    const near = (k, d) => { const I = ISLANDS[k]; return Math.hypot(target.x - I.x, target.z - I.z) < d; };
    if (!this.hinted.has('cocoon') && near(this.cocoon.k, 14)) { this.hinted.add('cocoon'); return 'Someone is inside that storm cocoon. Blow a way in!'; }
    if (!this.hinted.has('rainbow') && (near(this.lilac, 15) || Math.hypot(target.x - this.bridgeA.x, target.z - this.bridgeA.z) < 6)) {
      this.hinted.add('rainbow');
      return 'Clouds fizzle in that warm air. Maybe the long cloud above could make it rain…';
    }
    if (!this.hinted.has('ice') && near(this.ice.k, 14) && this.ice.amt > 0) { this.hinted.add('ice'); return 'A friend is frozen in the ice! A jolt might crack it.'; }
    return null;
  }
}
