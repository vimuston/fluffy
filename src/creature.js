// Fluffy cloud critters that live on top of the clouds.
// Their bodies and faces are volumetric (drawn by the cloud raymarcher, see crSdf in shaders.js); this file
// moves a few empty transforms the shader reads, and runs their little lives.
//
// Creature: one critter. Hops (leaving soft dents), climbs columns, hops down slopes, tumbles when blown,
//   floats back up when it falls, and has lots of idle business: looking around, rubbing its eyes, napping,
//   waving at balloons, yawning, twirling, bouncing, sitting, dancing, sneezing, scratching, patting the cloud.
// Troupe: the pink leader plus friends. The leader finds its way along the clouds (and the paths you build) to
//   clouds it hasn't visited; on each new cloud a friend of that cloud's colour drifts down and joins. Friends
//   follow the leader's footsteps and gather round it, so the group moves as one.
import * as THREE from 'three';
import { ISLANDS } from './sim.js';

const SURF = 0.42; // density where the cloud reads as solid (matches the shader's eroded surface)
const SINK = 0.26; // how far a creature sits down into the cloud (hides where its feet meet it)
const MAX_HOP = 1.2; // highest step it can hop straight up onto (world units)
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const angLerp = (a, b, k) => { const d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * k; };
const wob = (t, a, b, ph) => Math.sin(t * a + ph) * Math.sin(t * b + ph * 1.7); // slow organic wobble

// body-space rig (model units, see crSdf): arm pivots and rest directions, leg rest direction, eye spots
const ARM_REST = [new THREE.Vector3(-0.17, -0.15, 0.04).normalize(), new THREE.Vector3(0.17, -0.15, 0.04).normalize()];
const ARM_PIVOT = [new THREE.Vector3(-0.33, 0.5, 0.03), new THREE.Vector3(0.33, 0.5, 0.03)];
const LEG_REST = new THREE.Vector3(0, -0.07, 0.04).normalize();
const EYE = [new THREE.Vector3(-0.125, 0.57, 0.3), new THREE.Vector3(0.125, 0.57, 0.3)];
const HEAD_TOP = [new THREE.Vector3(-0.12, 0.96, 0.02), new THREE.Vector3(0.12, 0.96, 0.02)];
const ARM_LEN = 0.29;

export const LEADER_COLOR = [1.0, 0.6, 0.82];

// ---------- surface queries shared by everyone ----------
function colTop(sim, gx, gz, gyMax) {
  const { nx, ny, nz, dens } = sim;
  if (gx < 0 || gz < 0 || gx >= nx || gz >= nz) return -1;
  const base = gx + nx * ny * gz;
  const shell = sim.shell;
  for (let y = Math.min(ny - 1, Math.floor(gyMax)); y >= 0; y--) {
    const d = dens[base + nx * y];
    if (d > SURF && !shell[base + nx * y]) {
      const above = y + 1 < ny ? dens[base + nx * (y + 1)] : 0;
      return y + Math.min(1, Math.max(0, (d - SURF) / Math.max(1e-3, d - above)));
    }
  }
  return -1;
}
// highest cloud surface at (x, z) at or below maxY (world); null over a hole
function surfaceAt(sim, x, z, maxY = Infinity) {
  const c = sim.cell;
  const gx = (x - sim.min[0]) / c - 0.5, gz = (z - sim.min[2]) / c - 0.5;
  const gyMax = maxY === Infinity ? sim.ny - 1 : (maxY - sim.min[1]) / c - 0.5;
  if (gyMax < 0) return null;
  const x0 = Math.floor(gx), z0 = Math.floor(gz), fx = gx - x0, fz = gz - z0;
  let sum = 0, wsum = 0, holes = 0;
  for (let k = 0; k < 4; k++) {
    const ox = k & 1, oz = k >> 1;
    const w = (ox ? fx : 1 - fx) * (oz ? fz : 1 - fz);
    const cx = x0 + ox, cz = z0 + oz;
    // the puzzle's rain cloud floats over the gap to rain from, not to stand on
    const held = cx >= 0 && cz >= 0 && cx < sim.nx && cz < sim.nz && sim.rainHold[cx + sim.nx * cz];
    const t = colTop(sim, cx, cz, held ? Math.min(gyMax, ((sim.warmTop ?? 99) - sim.min[1]) / c - 0.5) : gyMax);
    if (t < 0) { holes += w; continue; }
    sum += t * w; wsum += w;
  }
  const extra = sim.extraSurface ? sim.extraSurface(x, z) : null; // e.g. the rainbow bridge
  const ok = extra != null && extra <= maxY + 0.3 ? extra : null;
  if (holes > 0.55 || wsum <= 0) return ok;
  const y = sim.min[1] + (sum / wsum + 0.5) * c;
  return ok != null && ok > y ? ok : y;
}

// cloud density at a world point (nearest cell)
function densAt(sim, x, y, z) {
  const gx = Math.round((x - sim.min[0]) / sim.cell - 0.5), gy = Math.round((y - sim.min[1]) / sim.cell - 0.5), gz = Math.round((z - sim.min[2]) / sim.cell - 0.5);
  if (gx < 0 || gy < 0 || gz < 0 || gx >= sim.nx || gy >= sim.ny || gz >= sim.nz) return 0;
  return sim.dens[gx + sim.nx * (gy + sim.ny * gz)];
}
// columns the critters mustn't step onto (e.g. frozen ice)
function offLimits(sim, x, z) {
  const gx = Math.round((x - sim.min[0]) / sim.cell - 0.5), gz = Math.round((z - sim.min[2]) / sim.cell - 0.5);
  if (gx < 0 || gz < 0 || gx >= sim.nx || gz >= sim.nz) return false;
  return sim.noWalk[gx + sim.nx * gz] === 1;
}

// ---------- one critter ----------
export class Creature {
  constructor(sim, { color = LEADER_COLOR, troupe = null, leader = null, pos = null } = {}) {
    this.sim = sim;
    this.troupe = troupe;
    this.leader = leader; // null for the leader itself
    this.color = color;
    this.root = new THREE.Group(); // position + yaw
    this.leanG = new THREE.Group(); // lean / lying down (pivots at the feet)
    this.jiggle = new THREE.Group(); // head tilt + wobble
    this.squash = new THREE.Group(); // squash & stretch around the feet
    this.root.add(this.leanG); this.leanG.add(this.jiggle); this.jiggle.add(this.squash);
    this.size = 0.5;
    this.grow = 1; // < 1 while materialising out of the cloud
    this.dragged = 0; // > 0 while being pulled along by a hand-holding partner
    this.hands = []; // [{ k: arm index, p: world point }] while holding hands with neighbours in the chain
    this.root.scale.setScalar(this.size);

    // start standing on the cloud (dropping in from above could land in a gap and count as a fall)
    const start = this.surfaceTop(0.5, 0.5);
    this.pos = pos ? pos.clone() : new THREE.Vector3(0.5, start != null ? start - SINK : sim.min[1] + 9, 0.5);
    this.home = this.pos.clone();
    this.vel = new THREE.Vector3();
    this.state = 'fall';
    this.timer = 0;
    this.yaw = rand(0, 6.28); this.yawTo = this.yaw;
    this.heading = Math.random() * Math.PI * 2;
    this.sq = 0; this.sqV = 0; // squash spring
    this.dip = 0; this.dipV = 0; // extra sink on landing
    this.prevY = this.pos.y; this.stretchS = 0; this.wobble = 0;
    this.tilt = 0; this.tiltV = 0; this.tiltTo = 0; // head tilt spring
    this.leanAmt = 0; this.lie = 0; this.lieV = 0; this.lift = 0; this.spin = null;
    this.blink = rand(1.5, 4);
    this.eyeOpen = [1, 1];
    this.mouthO = 0;
    this.idleFor = 0;
    this.tired = rand(0, 20); // grows with hops; high = more likely to nap
    this.waveCool = rand(6, 14);
    this.act = null; // { kind, t, dur, ... } idle business
    this.ph = Math.random() * 100; // personal phase for wobbles
    this.armDir = ARM_REST.map((v) => v.clone());
    this.armVel = [new THREE.Vector3(), new THREE.Vector3()];
    this.armK = [rand(70, 95), rand(70, 95)];
    this.reach = [1, 1];
    this.legDir = [LEG_REST.clone(), LEG_REST.clone()];
    this.events = []; // for main.js: { kind: 'hop'|'poof', amt } | { kind: 'wave', balloon } | { kind: 'puff', pos }
    this.root.position.copy(this.pos);
  }

  // hand the raymarcher this critter's pose, into slot k of the uniform arrays (call after update)
  writeUniforms(u, k) {
    this.root.updateMatrixWorld(true);
    u.uCrBody.value[k].copy(this.squash.matrixWorld).invert();
    const a = this.armDir, r = this.reach;
    u.uCrArmA.value[k].set(a[0].x, a[0].y, a[0].z, r[0]);
    u.uCrArmB.value[k].set(a[1].x, a[1].y, a[1].z, r[1]);
    u.uCrLegA.value[k].set(this.legDir[0].x, this.legDir[0].y, this.legDir[0].z, 0);
    u.uCrLegB.value[k].set(this.legDir[1].x, this.legDir[1].y, this.legDir[1].z, 0);
    u.uCrFace.value[k].set(this.eyeOpen[0], this.eyeOpen[1], this.mouthO, this.variant ? 1 + (this.dissolve || 0) : 0);
    u.uCrCol.value[k].set(this.color[0], this.color[1], this.color[2], this.size * Math.max(0.05, this.grow));
    const c = new THREE.Vector3(0, 0.46, 0);
    this.squash.localToWorld(c);
    const sc = Math.max(this.squash.scale.x, this.squash.scale.y) * Math.max(1, r[0], r[1]);
    const rad = 0.9 * this.size * Math.max(0.05, this.grow) * sc;
    u.uCrBound.value[k].set(c.x, c.y, c.z, rad);
    return [c, rad];
  }

  surface(x, z, maxY) { return surfaceAt(this.sim, x, z, maxY); }
  surfaceTop(x, z) { return surfaceAt(this.sim, x, z, Infinity); }

  dent(amt) {
    const p = this.pos;
    this.sim.dent(this.sim.toGrid([p.x, p.y + SINK * 0.5, p.z]), (0.55 + 0.3 * amt) * this.size, amt);
  }

  // ---- reactions ----
  blow(o, d, radius, strength, dt) {
    if (this.self) return;
    const c = this.pos.clone().add(new THREE.Vector3(0, 0.5 * this.size, 0));
    const v = c.sub(o);
    const t = v.dot(d);
    if (t <= 0) return;
    const perp = v.addScaledVector(d, -t).length();
    const R = radius + 0.45 * this.size;
    if (perp > R) return;
    const f = 1 - perp / R;
    if (this.state === 'bubble') { this.bubble.push.addScaledVector(d, strength * 0.12 * f * dt); return; }
    if (this.state !== 'fall') {
      if (f < 0.25) return; // a light breeze just ruffles it
      this.act = null;
      this.state = 'fall';
      this.vel.set(0, 1.2, 0);
      this.events.push({ kind: 'hop', amt: 0.8 });
    }
    this.vel.addScaledVector(d, strength * 0.5 * f * dt);
  }

  // wrapped in a bubble that floats up above where it fell (Bubble Bobble style)
  enterBubble() {
    this.act = null;
    this.state = 'bubble';
    const p = this.pos;
    // drift back over the spot it last stood on, so popping it drops it onto the cloud
    const anchor = new THREE.Vector3(this.home.x, 0, this.home.z);
    this.bubble = { t: 0, grow: 0.2, anchor, push: new THREE.Vector3(), y: Math.max(this.home.y + 2.2, p.y + 0.8) };
    this.vel.multiplyScalar(0.2);
    this.events.push({ kind: 'bubble', pos: p.clone() });
  }
  bubbleSphere() {
    if (this.state !== 'bubble') return null;
    return { c: this.pos.clone().add(new THREE.Vector3(0, 0.27, 0)), r: 0.44 * this.bubble.grow, t: this.bubble.t };
  }
  pop() {
    if (this.state !== 'bubble') return;
    const sp = this.bubbleSphere();
    this.events.push({ kind: 'pop', pos: sp.c });
    this.bubble = null;
    this.state = 'fall';
    this.vel.set(0, 0.6, 0);
    this.sqV += 3;
  }

  startle(p) {
    if (this.self) return;
    if (this.state === 'fall' || this.state === 'bubble') return;
    if (p.distanceTo(this.pos) > 6) return;
    this.act = null;
    this.hopTo(this.pos.x + rand(-0.3, 0.3), this.pos.z + rand(-0.3, 0.3), rand(1.1, 1.6));
  }

  startAct(kind, extra = {}) {
    const dur = { look: rand(1.2, 2.6), rub: rand(1.3, 2.0), nap: rand(6, 13), yawn: rand(2.0, 2.6), bounce: rand(1.2, 1.9),
      sit: rand(3, 6), dance: rand(2.4, 4), sneeze: 1.8, scratch: rand(1.4, 2.2), pat: rand(1.5, 2.4), wave: rand(2.2, 3.4) }[kind] ?? 2;
    this.act = { kind, t: 0, dur, side: Math.random() < 0.5 ? 0 : 1, ...extra };
    if (kind === 'look') {
      this.act.dir = Math.random() < 0.5 ? -1 : 1;
      this.act.base = this.yaw;
      this.yawTo = this.yaw + this.act.dir * rand(0.5, 1.0);
    }
    if (kind === 'twirl') {
      this.act = null;
      if (this.hopTo(this.pos.x + rand(-0.05, 0.05), this.pos.z + rand(-0.05, 0.05), rand(0.4, 0.55))) {
        this.spin = { t: 0, dur: this.hop.dur + this.timer, dir: Math.random() < 0.5 ? -1 : 1 };
      }
    }
  }

  // ---- movement ----
  hopTo(x, z, arc) {
    // land on the highest cloud within a big hop's reach, never on one floating far overhead
    const y1 = this.surface(x, z, this.pos.y + SINK + MAX_HOP + 1.2) ?? (this.state === 'climb' ? this.surfaceTop(x, z) : null);
    if (y1 == null) return false;
    const p1 = new THREE.Vector3(x, y1 - SINK, z);
    const dx = x - this.pos.x, dz = z - this.pos.z;
    const dist = Math.hypot(dx, dz), dh = p1.y - this.pos.y;
    if (dist > 0.05) this.yawTo = Math.atan2(dx, dz);
    this.hop = {
      p0: this.pos.clone(), p1,
      arc: arc ?? (0.28 + Math.max(0, dh) * 0.75 + dist * 0.12) * rand(0.8, 1.3),
      dur: (0.3 + dist * 0.12 + Math.abs(dh) * 0.06) * rand(0.88, 1.18),
      t: 0,
    };
    this.state = 'crouch';
    this.timer = !this.leader && this.troupe?.player ? rand(0.04, 0.07) : rand(0.07, 0.17);
    if (!this.leader) this.troupe?.leaderHopping();
    return true;
  }

  // hop (or climb) toward a chosen spot
  go(x, z) {
    const a = Math.atan2(x - this.pos.x, z - this.pos.z);
    if (offLimits(this.sim, x, z)) return false;
    // the highest surface within hopping reach (a cloud floating far overhead isn't a step up)
    const reachTop = this.surface(x, z, this.pos.y + SINK + MAX_HOP + 0.3);
    if (reachTop != null && reachTop - (this.pos.y + SINK) <= MAX_HOP) return this.hopTo(x, z);
    const top = this.surfaceTop(x, z);
    if (top == null) return false;
    const dh = top - (this.pos.y + SINK);
    if (dh <= MAX_HOP) return this.hopTo(x, z);
    // too tall to hop: walk the line to the foot of the column and climb
    const dir = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    const y0 = this.pos.y + SINK;
    let wall = null;
    for (let s = 0.12; s <= 2.0; s += 0.1) {
      const wx = this.pos.x + dir.x * s, wz = this.pos.z + dir.z * s;
      const t = this.surfaceTop(wx, wz);
      // a wall is cloud rising from where we stand, not a cloud floating somewhere above
      const solid = densAt(this.sim, wx, y0 + 0.35, wz) > SURF || densAt(this.sim, wx, y0 + 0.8, wz) > SURF;
      if (t != null && t - y0 > 0.6 && solid) { wall = { s, x: wx, z: wz }; break; }
    }
    if (!wall && reachTop == null) return false; // nothing to land on within reach, only cloud far above
    if (!wall) return this.hopTo(x, z);
    const back = 0.16;
    const sx = this.pos.x + dir.x * Math.max(0, wall.s - back), sz = this.pos.z + dir.z * Math.max(0, wall.s - back);
    let lx = wall.x, lz = wall.z, ltop = -1;
    for (const k of [0.25, 0.5, 0.8, 1.1]) {
      const wx = wall.x + dir.x * k, wz = wall.z + dir.z * k, t = this.surfaceTop(wx, wz) ?? -1;
      if (t > ltop + 0.05) { ltop = t; lx = wx; lz = wz; }
    }
    this.climb = { dir, wx: lx, wz: lz };
    if (Math.hypot(sx - this.pos.x, sz - this.pos.z) > 0.25 && this.surfaceTop(sx, sz) != null) {
      this.afterHop = 'climb';
      return this.hopTo(sx, sz);
    }
    this.startClimb();
    return true;
  }

  // free wandering hop (no particular goal)
  wander() {
    const y0 = this.pos.y + SINK;
    if (Math.random() < 0.3) this.heading += rand(-1.2, 1.2);
    const wantClimb = Math.random() < 0.3;
    let best = null, bestS = -1e9;
    const nRand = 14, nRing = wantClimb ? 36 : 0;
    for (let k = 0; k < nRand + nRing; k++) {
      const ring = k >= nRand;
      const a = ring ? ((k - nRand) % 12) / 12 * Math.PI * 2 : this.heading + (k < 8 ? rand(-0.9, 0.9) : rand(-Math.PI, Math.PI));
      const r = ring ? [0.8, 1.3, 1.9][Math.floor((k - nRand) / 12)] : rand(0.45, 1.6) * (Math.random() < 0.15 ? 0.5 : 1);
      const x = this.pos.x + Math.sin(a) * r, z = this.pos.z + Math.cos(a) * r;
      if (offLimits(this.sim, x, z)) continue;
      const s = this.surfaceTop(x, z);
      if (s == null) continue;
      const dh = s - y0;
      if (dh < -6) continue;
      if (ring && dh <= MAX_HOP) continue;
      let score = Math.cos(a - this.heading) + rand(0, 0.9) + Math.min(dh, 1) * 0.2;
      // stay on the cloud: avoid spots right next to a drop-off
      if (this.surfaceTop(x + Math.sin(a) * 0.8, z + Math.cos(a) * 0.8) == null) score -= 2.5;
      if (this.surfaceTop(x + Math.sin(a + 1.6) * 0.6, z + Math.cos(a + 1.6) * 0.6) == null) score -= 1.0;
      if (this.surfaceTop(x + Math.sin(a - 1.6) * 0.6, z + Math.cos(a - 1.6) * 0.6) == null) score -= 1.0;
      if (dh > MAX_HOP) score += wantClimb ? 1.2 : -1.0;
      if (score > bestS) { bestS = score; best = { x, z, a }; }
    }
    if (!best) {
      this.heading += Math.PI * rand(0.6, 1.4);
      this.state = 'idle'; this.timer = rand(0.3, 0.8);
      return;
    }
    this.heading = best.a;
    this.tired += 1;
    this.go(best.x, best.z);
  }

  startClimb() {
    this.state = 'climb';
    this.act = null;
    this.yawTo = Math.atan2(this.climb.dir.x, this.climb.dir.z);
  }

  land(impact) {
    const amt = Math.min(1, 0.5 + impact * 0.2);
    this.dent(this.troupe?.ring ? amt * 0.12 : amt); // ring-dance hops are light, or ten of them would dig a hole
    this.sqV += (3.2 + impact * 1.8) * rand(0.85, 1.2);
    this.dipV -= 0.9 + impact * 0.7; // sink into the fluff, then bob back up
    this.wobble = Math.min(0.24, (0.05 + impact * 0.04) * rand(0.8, 1.3));
    this.tiltV += rand(-1.5, 1.5);
    this.events.push({ kind: 'poof', amt: amt * (this.leader ? 0.6 : 1) });
    this.vel.set(0, 0, 0);
    this.home.copy(this.pos);
    if (!this.leader) this.troupe?.crumb(this.pos);
    if (this.afterHop === 'climb') { this.afterHop = null; this.startClimb(); return; }
    this.state = 'idle';
    const r = Math.random();
    this.timer = r < 0.62 ? rand(0.04, 0.4) : r < 0.9 ? rand(0.8, 2.2) : rand(2.5, 4.5);
    if (!this.leader && this.troupe?.player) this.timer = 0.04;
    if (this.troupe?.travelling && !this.leader) this.timer = Math.min(this.timer, rand(0.05, 0.5));
    if (this.arriving) { this.arriving = false; this.troupe?.friendLanded(this); }
  }

  // pick something to do when an idle pause ends
  chooseNext(env) {
    if ((this.troupe?.ring || this.troupe?.watch) && !this.resident) { this.state = 'idle'; this.timer = this.troupe?.player && !this.leader ? 0.1 : 1; return; } // the dance / the show leads
    if (!this.leader && this.troupe?.player) { this.playerStep(); return; }
    if (this.resident) {
      // thawed friend waiting on its cloud for the others to come and get it
      if (this.idleAct(0.5)) return;
      if (Math.random() < 0.3) { this.wander(); return; }
      this.state = 'idle'; this.timer = rand(0.8, 2.5);
      return;
    }
    // wave at a balloon passing nearby (the leader decides; friends join in via the troupe)
    if (!this.leader && this.waveCool <= 0 && env.balloons) {
      let best = null, bd = 1e9;
      for (const b of env.balloons) {
        const dx = b.pos.x - this.pos.x, dz = b.pos.z - this.pos.z, dy = b.pos.y - this.pos.y;
        const d = Math.hypot(dx, dz);
        if (d < 16 && d > 2.5 && dy > -3 && dy < 10 && d < bd) { bd = d; best = b; }
      }
      if (best && Math.random() < 0.75) {
        this.startAct('wave', { balloon: best, told: false });
        this.waveCool = rand(18, 35);
        this.troupe?.everyone('wave', this, { balloon: best, told: true });
        return;
      }
    }
    if (this.leader) { this.follow(env); return; }
    const tr = this.troupe;
    // just met someone: stay and say hello (no running off)
    if (tr && tr.greetT > 0) {
      const b = tr.greeter ?? tr.buddy;
      if (b) this.yawTo = angLerp(this.yaw, Math.atan2(b.pos.x - this.pos.x, b.pos.z - this.pos.z), 0.5);
      const r0 = Math.random();
      if (r0 < 0.25) { this.startAct('bounce'); return; }
      if (r0 < 0.4) { this.startAct('dance'); tr.everyone('dance', this); return; }
      if (r0 < 0.5 && tr.buddy && tr.buddy.hands.length) { tr.tug(tr.buddy, this); return; }
      this.state = 'idle'; this.timer = rand(0.8, 1.8);
      return;
    }
    // all ten together and standing on a cloud not danced on yet: dance now (the ring gathers everyone)
    if (tr?.finale && !tr.members.some((m) => m.state === 'bubble' || m.state === 'emerge')) {
      const here = tr.islandAt(tr.colOf(this.pos), this.pos.y);
      if (here >= 0 && !tr.finale.danced.has(here)) { tr.startRing(here); return; }
    }
    // a friend is stuck in a bubble: everyone stays put and waits for it to be popped
    const stuck = tr?.members.find((m) => m !== this && m.state === 'bubble');
    if (stuck) {
      this.yawTo = Math.atan2(stuck.pos.x - this.pos.x, stuck.pos.z - this.pos.z);
      const r1 = Math.random();
      if (r1 < 0.2) { this.startAct('wave', { balloon: stuck, told: true }); return; }
      if (r1 < 0.35) { this.startAct(pick(['look', 'bounce', 'scratch'])); return; }
      this.state = 'idle'; this.timer = rand(0.8, 1.8);
      return;
    }
    // stick together: wait for anyone who has fallen behind
    if (tr) {
      const lag = tr.members.find((m, i) => {
        if (m === this || m.state === 'emerge' || m.state === 'bubble') return false;
        const sl = tr.slots[i - 1];
        return sl && Math.hypot(m.pos.x - sl.x, m.pos.z - sl.z) > 2.4;
      });
      if (lag) {
        this.yawTo = Math.atan2(lag.pos.x - this.pos.x, lag.pos.z - this.pos.z);
        this.state = 'idle'; this.timer = rand(0.5, 1.2);
        if (Math.random() < 0.15) this.startAct('look');
        return;
      }
    }
    // all ten together: tour the clouds, dancing a ring on every one not danced on yet
    if (tr?.finale) {
      const here = tr.islandAt(tr.colOf(this.pos), this.pos.y);
      if (here >= 0 && !tr.finale.danced.has(here)) { tr.startRing(here); return; }
      const tour = tr.navigateTour(this);
      if (tour && this.go(tour.x, tour.z)) return;
      if (this.idleAct(0.5)) return;
      this.wander();
      return;
    }
    // leader: travel toward an unvisited cloud if there's a way, otherwise potter about
    const nav = this.troupe?.navigate(this);
    const travelling = nav && nav.target;
    const r = Math.random();
    const napChance = smooth(18, 45, this.tired) * (travelling ? 0.12 : 0.45);
    if (r < napChance) { this.startAct('nap'); this.troupe?.everyone('nap', this); return; }
    if (!travelling || Math.random() < 0.25) {
      const idle = this.idleAct(travelling ? 0.25 : nav?.wait ? 0.55 : 0.4);
      if (idle) return;
    }
    if (travelling) { if (this.go(nav.target.x, nav.target.z)) return; }
    if (nav?.wait) {
      // the next cloud is out of reach: gaze across at it, sometimes pace about a little
      this.yawTo = Math.atan2(nav.wait.x - this.pos.x, nav.wait.z - this.pos.z);
      if (Math.random() < 0.6) { this.state = 'idle'; this.timer = rand(0.8, 2.2); return; }
    }
    this.wander();
  }

  // Fluffy under the player's control: hop the way the keys point, climb what's in the way,
  // never step off into thin air; idle animations only after standing still a while
  playerStep() {
    const P = this.troupe.player;
    const m = P.move;
    const moving = m.lengthSq() > 0.01;
    const dir = moving ? new THREE.Vector3(m.x, 0, m.z).normalize() : new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    if (P.hop) {
      P.hop = false;
      const far = moving ? 1.7 : 0;
      const x = this.pos.x + dir.x * far, z = this.pos.z + dir.z * far;
      const top = this.surface(x, z, this.pos.y + SINK + MAX_HOP + 0.6); // within a hop's reach only
      if (moving && top != null) { this.hopTo(x, z, 1.15); return; }
      this.hopTo(this.pos.x, this.pos.z, 0.9); // a bounce on the spot
      return;
    }
    if (moving && !P.jumpHeld) {
      P.still = 0;
      this.state = 'walk';
      this.stepAcc ??= 0;
      return;
    }
    if (moving) {
      P.still = 0;
      const step = (P.run ? 1.5 : 1.05) * Math.min(1, m.length());
      for (const turn of [0, 0.45, -0.45, 0.9, -0.9]) {
        const c = Math.cos(turn), sn = Math.sin(turn);
        const dx = dir.x * c + dir.z * sn, dz = -dir.x * sn + dir.z * c;
        for (const f of [1, 0.6]) {
          const x = this.pos.x + dx * Math.max(0.35, step) * f, z = this.pos.z + dz * Math.max(0.35, step) * f;
          if (offLimits(this.sim, x, z) || this.surfaceTop(x, z) == null) continue;
          if (this.go(x, z)) return;
        }
      }
      this.yawTo = Math.atan2(dir.x, dir.z); // nowhere to go that way: just look
      this.state = 'idle'; this.timer = 0.12;
      return;
    }
    if (P.still > 5 && !this.breath && this.idleAct(0.08)) return;
    this.state = 'idle'; this.timer = 0.08;
  }

  // maybe start an idle animation; returns true if one started
  idleAct(chance) {
    if (Math.random() > chance) return false;
    const kind = pick(['look', 'look', 'rub', 'yawn', 'twirl', 'bounce', 'sit', 'dance', 'sneeze', 'scratch', 'pat']);
    this.startAct(kind);
    if (kind === 'dance' && Math.random() < 0.5) this.troupe?.everyone('dance', this); // dancing is catching
    return true;
  }

  // friends: stay with the group
  follow(env) {
    const goal = this.troupe.goalFor(this);
    const dx = goal.x - this.pos.x, dz = goal.z - this.pos.z, d = Math.hypot(dx, dz);
    if (d < 0.3) {
      const tr = this.troupe;
      if (this.hands.length) {
        this.yawTo = this.leader.yaw + rand(-0.2, 0.2);
        if (tr.buddy === this && this.leader.hands.length && Math.random() < (tr.greetT > 0 ? 0.3 : 0.12)) { tr.tug(this, this.leader); return; }
        if (Math.random() < 0.15 && this.idleAct(1)) return;
        this.state = 'idle'; this.timer = rand(0.5, 1.8);
        return;
      }
      if (this.idleAct(0.35)) return;
      this.yawTo = angLerp(this.yaw, this.leader.yaw, 0.6) + rand(-0.4, 0.4);
      this.state = 'idle'; this.timer = rand(0.4, 2.5);
      return;
    }
    const step = Math.min(d, rand(0.9, 1.4));
    const tx = this.pos.x + (dx / d) * step, tz = this.pos.z + (dz / d) * step;
    if (this.surfaceTop(tx, tz) != null && this.go(tx, tz)) return;
    if (d <= 1.9 && this.go(goal.x, goal.z)) return;
    const hx = this.pos.x + (dx / d) * step * 0.5, hz = this.pos.z + (dz / d) * step * 0.5;
    if (this.surfaceTop(hx, hz) != null && this.go(hx, hz)) return;
    this.state = 'idle'; this.timer = rand(0.3, 0.8);
  }

  update(dt, time, env) {
    dt = Math.min(dt, 0.05);
    const s = this.sim;
    const p = this.pos;
    this.waveCool -= dt;
    const T = time + this.ph;

    switch (this.state) {
      case 'idle': {
        const surf = this.surface(p.x, p.z, p.y + SINK + 0.25);
        if (surf == null || surf < p.y + SINK - 0.4) { this.act = null; this.state = 'fall'; this.vel.set(0, 0, 0); break; }
        // cloud grew right over it (it's buried, not just under an overhang): climb out
        if (densAt(this.sim, p.x, p.y + 0.3, p.z) > 0.6 && densAt(this.sim, p.x, p.y + 0.5, p.z) > 0.6) {
          const top = this.surfaceTop(p.x, p.z);
          if (top != null && top > p.y + 0.5) {
            this.climb = { dir: new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)), wx: p.x, wz: p.z };
            this.startClimb();
            break;
          }
        }
        const dy = surf - SINK - p.y;
        if (Math.abs(dy) > 0.015) p.y += dy * Math.min(1, dt * 3.5); // ignore tiny wobbles in the fluff
        this.idleFor += dt;
        const pl = !this.leader && this.troupe?.player;
        if (pl && (pl.move.lengthSq() > 0.01 || pl.hop) && !this.troupe.ring && !this.troupe.watch) {
          if (this.act && this.act.kind !== 'wave') this.act = null;
          if (this.timer > 0.03) this.timer = 0.03;
        }
        if (this.act) {
          this.runAct(dt, T, env);
        } else {
          this.timer -= dt;
          if (this.idleFor > 1.2 && env.camPos && Math.random() < dt * 0.4) {
            this.yawTo = Math.atan2(env.camPos.x - p.x, env.camPos.z - p.z) + rand(-0.3, 0.3); // peek at the viewer
            this.tiltTo = rand(-0.18, 0.18);
          }
          if (this.timer <= 0) { this.idleFor = 0; this.tiltTo = 0; this.chooseNext(env); }
        }
        break;
      }
      case 'walk': {
        const P = this.troupe?.player, m = P?.move;
        if (!P || m.lengthSq() < 0.01 || P.jumpHeld || P.hop || this.troupe.ring || this.troupe.watch) {
          this.state = 'idle'; this.timer = 0; this.tiltTo = 0; break;
        }
        const below = this.surface(p.x, p.z, p.y + SINK + 0.25);
        if (below == null || below < p.y + SINK - 0.5) { this.state = 'fall'; this.vel.set(0, 0, 0); this.tiltTo = 0; break; }
        const speed = (P.run ? 1.8 : 1.1) * Math.min(1, m.length());
        const dir = new THREE.Vector3(m.x, 0, m.z).normalize();
        this.yawTo = Math.atan2(dir.x, dir.z);
        let moved = false;
        for (const turn of [0, 0.5, -0.5, 1.0, -1.0]) {
          const c = Math.cos(turn), sn = Math.sin(turn);
          const dx = dir.x * c + dir.z * sn, dz = -dir.x * sn + dir.z * c;
          const nx = p.x + dx * speed * dt, nz = p.z + dz * speed * dt;
          if (offLimits(s, nx, nz)) continue;
          const top = this.surface(nx, nz, p.y + SINK + 0.45); // small steps up are fine
          if (top == null) continue;
          const dy = top - SINK - p.y;
          if (dy < -0.5) continue;                                // a drop: that's for hopping
          if (densAt(s, nx + dx * 0.25, p.y + 0.55, nz + dz * 0.25) > 0.55) continue; // walking into a wall
          p.x = nx; p.z = nz;
          p.y += dy * Math.min(1, dt * 12);
          moved = true;
          break;
        }
        if (!moved) {
          // a wall or a drop straight ahead: climb up it or hop down, the usual way
          const x = p.x + dir.x * 1.0, z = p.z + dir.z * 1.0;
          if (!offLimits(s, x, z) && this.surfaceTop(x, z) != null && this.go(x, z)) { this.tiltTo = 0; break; }
          this.tiltTo *= 0.8;
          break;
        }
        // the waddle: rock side to side, little steps, soft footprints
        this.walkPh = (this.walkPh ?? 0) + dt * (7 + speed * 6); // quick little steps
        this.tiltTo = Math.sin(this.walkPh) * 0.27; // a big side-to-side rock
        this.stepAcc += speed * dt;
        if (this.stepAcc > 0.2) {
          this.stepAcc = 0;
          this.dent(0.1);
          this.sqV += 0.9;
          this.events.push({ kind: 'step', amt: 0.06 });
        }
        this.home.copy(p);
        this.troupe?.crumb(p);
        break;
      }
      case 'crouch': {
        this.timer -= dt;
        this.sq += (0.42 - this.sq) * Math.min(1, dt * 30);
        if (this.timer <= 0) {
          this.state = 'air';
          this.sqV -= rand(5, 7);
          this.events.push({ kind: 'hop', amt: Math.min(1, this.hop.arc * 1.2) * (this.leader ? 0.6 : 1) });
        }
        break;
      }
      case 'air': {
        const h = this.hop;
        h.t += dt / h.dur;
        const t = Math.min(1, h.t);
        const e = t * t * (3 - 2 * t) * 0.35 + t * 0.65; // lifts off and settles rather than moving linearly
        p.lerpVectors(h.p0, h.p1, e);
        p.y = h.p0.y + (h.p1.y - h.p0.y) * t + 4 * h.arc * t * (1 - t);
        if (t >= 1) {
          const surf = this.surface(p.x, p.z, p.y + 0.5);
          if (surf == null) { this.state = 'fall'; this.vel.set(0, -1, 0); break; }
          p.y = surf - SINK;
          this.land(Math.max(0, h.arc * 2 + (h.p0.y - h.p1.y)));
        }
        break;
      }
      case 'climb': {
        const c = this.climb;
        const top = this.surfaceTop(c.wx, c.wz);
        const here = this.surface(p.x, p.z, p.y + 0.3);
        if (top == null && here == null) { this.state = 'fall'; this.vel.set(0, 0, 0); break; }
        p.y += (0.75 + 0.35 * Math.max(0, Math.sin(T * 9))) * dt; // pulls in little heaves
        if (top == null || p.y + SINK >= top - 0.1) {
          if (!(top != null && this.hopTo(c.wx, c.wz, 0.22))) { this.state = 'idle'; this.timer = 0.3; }
        }
        break;
      }
      case 'fall': {
        this.vel.y = Math.max(this.vel.y - 7.5 * dt, -3.0); // fluffy: slow terminal speed
        if (env.wind) this.vel.addScaledVector(env.wind, dt * 0.08);
        this.vel.x *= Math.exp(-dt * 0.8); this.vel.z *= Math.exp(-dt * 0.8);
        p.addScaledVector(this.vel, dt);
        if (this.vel.lengthSq() > 0.5) this.yawTo = Math.atan2(this.vel.x, this.vel.z);
        const surf = this.vel.y <= 0 ? this.surface(p.x, p.z, p.y + 0.4) : null;
        if (surf != null && p.y <= surf - SINK) {
          const impact = -this.vel.y;
          p.y = surf - SINK;
          this.land(impact * 0.8);
        } else if (p.y < s.min[1] - 1.5 || p.distanceTo(this.home) > 45
          || (p.y < this.home.y - 1.6 && this.vel.y < 0 && this.surface(p.x, p.z, p.y + 0.4) == null)) {
          this.enterBubble();
        }
        break;
      }
      case 'bubble': {
        // fell off: bobbing in a bubble above where it fell, until someone pops it
        const bb = this.bubble;
        bb.t += dt;
        bb.grow = Math.min(1, bb.grow + dt * 2.5);
        bb.anchor.addScaledVector(bb.push, dt * 0.8);
        bb.push.multiplyScalar(Math.exp(-dt * 1.2));
        const goal = new THREE.Vector3(
          bb.anchor.x + Math.sin(T * 0.37) * 0.5,
          bb.y + Math.sin(T * 1.3) * 0.16,
          bb.anchor.z + Math.cos(T * 0.29) * 0.5);
        const want = goal.sub(p).clampLength(0, 1.6).add(bb.push);
        this.vel.lerp(want, Math.min(1, dt * 1.4));
        p.addScaledVector(this.vel, dt);
        this.yawTo += dt * 0.25 * Math.sin(T * 0.21); // slowly turning inside
        break;
      }
      case 'frozen': break; // encased in ice: perfectly still
      case 'ascend': {
        // float up, higher than any cloud, drifting over to where the new cloud will be
        const a = this.asc;
        a.t += dt / 14; // a slow, floaty rise
        const u = Math.min(1, a.t), e = u * u * (3 - 2 * u);
        p.set(a.from.x + (this.ascendTo.x - a.from.x) * e, a.from.y + (this.ascendTo.y - a.from.y) * Math.sqrt(e), a.from.z + (this.ascendTo.z - a.from.z) * e);
        p.y += Math.sin(T * 2.2) * 0.08;
        this.yawTo += dt * 0.9;
        if (u >= 1) { this.state = 'dissolve'; this.dissolve = 0; }
        break;
      }
      case 'dissolve': {
        // swells, goes wispy and fades away as the new cloud grows out of it
        this.dissolve = Math.min(1, this.dissolve + dt / 3);
        this.grow = 1 + this.dissolve * this.dissolve * 2.4;
        p.y += Math.sin(T * 1.7) * 0.01;
        this.yawTo += dt * 0.5;
        if (this.dissolve >= 1) this.state = 'popped';
        break;
      }
      case 'popped': break;
      case 'emerge': {
        // materialise out of the cloud: swell up from inside it while rising to the surface
        this.emergeT += dt / 1.8;
        const u = Math.min(1, this.emergeT);
        const top = this.surfaceTop(p.x, p.z);
        const e = 1 - Math.pow(1 - u, 3);
        this.grow = Math.max(0.02, e * (1 + 0.12 * Math.sin(u * Math.PI))); // a little overshoot
        if (top != null) p.y = top - SINK - 0.45 * (1 - e);
        if (u >= 1 && this.creator) {
          this.grow = 1;
          this.state = 'ascend';
          this.asc = { from: p.clone(), t: 0 };
          break;
        }
        if (u >= 1) {
          this.grow = 1;
          this.state = 'idle';
          this.timer = rand(0.3, 0.6);
          this.home.copy(p);
          this.sqV += 3;
          if (this.arriving) { this.arriving = false; this.troupe?.friendLanded(this); }
        }
        break;
      }
    }
    this.pose(dt, T);
  }

  runAct(dt, T, env) {
    const a = this.act;
    a.t += dt;
    if (a.kind === 'look') {
      this.tiltTo = a.dir * 0.14;
      if (a.t > a.dur * 0.5 && !a.flipped) {
        a.flipped = true;
        if (Math.random() < 0.55) { a.dir *= -1; this.yawTo = a.base + a.dir * rand(0.5, 1.0); }
      }
    } else if (a.kind === 'wave') {
      const b = a.balloon;
      this.yawTo = Math.atan2(b.pos.x - this.pos.x, b.pos.z - this.pos.z);
      this.tiltTo = Math.sin(a.t * 2) * 0.1;
      if (!a.told && a.t > 0.5) { a.told = true; this.events.push({ kind: 'wave', balloon: b }); }
    } else if (a.kind === 'nap') {
      if (a.t > a.dur) { this.startAct('rub'); this.tired = rand(0, 8); return; }
    } else if (a.kind === 'sneeze') {
      if (a.t > 0.95 && !a.done) {
        a.done = true;
        // a tiny real cloud puff pops out in front of its face
        const f = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
        const at = this.pos.clone().addScaledVector(f, 0.45 * this.size * 1.6).add(new THREE.Vector3(0, 0.55 * this.size, 0));
        this.events.push({ kind: 'puff', pos: at });
        this.sqV += 4;
      }
    } else if (a.kind === 'dance') {
      a.base ??= this.yaw;
      this.yawTo = a.base + Math.sin(a.t * 3) * 0.25;
    }
    if (this.act === a && a.t > a.dur) {
      this.act = null;
      this.timer = rand(0.2, 0.9);
    }
  }

  pose(dt, T) {
    const st = this.state, a = this.act;
    const k_ = a?.kind, at = a?.t ?? 0;
    const airborne = st === 'air' || st === 'fall' || st === 'bubble' || st === 'ascend';
    const napping = k_ === 'nap';
    // a twirl spins the whole body through the hop
    let spinYaw = 0;
    if (this.spin) {
      this.spin.t += dt;
      const u = Math.min(1, this.spin.t / this.spin.dur);
      spinYaw = this.spin.dir * Math.PI * 2 * (u * u * (3 - 2 * u));
      if (u >= 1) { this.spin = null; spinYaw = 0; }
    }
    this.yaw = angLerp(this.yaw, this.yawTo, Math.min(1, dt * (st === 'idle' ? 2.6 : 7)));

    // act-driven body targets
    let extraSq = 0, lift = 0, leanTo = st === 'air' ? 0.2 : st === 'climb' ? -0.12 : 0;
    if (k_ === 'yawn') { const u = smooth(0.35, 0.8, at) * (1 - smooth(a.dur - 0.5, a.dur, at)); extraSq = -0.3 * u; leanTo = -0.1 * u; }
    if (k_ === 'sit') extraSq = 0.24 * smooth(0, 0.4, at) * (1 - smooth(a.dur - 0.3, a.dur, at));
    if (k_ === 'bounce') { lift = Math.abs(Math.sin(at * 9)) * 0.28 * (1 - smooth(a.dur - 0.3, a.dur, at)); extraSq = (0.28 - lift) * 0.5 - 0.08; }
    if (k_ === 'dance') { lift = Math.abs(Math.sin(at * 6)) * 0.07; this.tiltTo = Math.sin(at * 6) * 0.24; }
    if (st === 'walk') lift = Math.abs(Math.sin(this.walkPh ?? 0)) * 0.045; // a little bob with each step
    if (k_ === 'sneeze') {
      if (at < 0.95) { leanTo = -0.22 * smooth(0.1, 0.9, at); extraSq = -0.1 * smooth(0.1, 0.9, at); }
      else if (at < 1.25) { leanTo = 0.38; extraSq = 0.25; }
      else this.tiltTo = Math.sin(at * 22) * 0.12 * (1 - smooth(1.3, 1.8, at)); // little head shake
    }
    if (k_ === 'pat') leanTo = 0.45;
    // played as Fluffy with the mouse captured: standing still, Fluffy looks the way the camera looks
    const face = !this.leader ? this.troupe?.player?.face : null;
    if (face != null && st === 'idle' && !a && !this.breath) this.yawTo = face;
    // blowing something out at where the player points: face it, lean in
    if (this.breath && (st === 'idle' || st === 'crouch' || st === 'air' || st === 'walk')) {
      this.yawTo = Math.atan2(this.breath.at.x - this.pos.x, this.breath.at.z - this.pos.z);
    }
    // tip the whole body back to look up (forward to look down): toward what it's blowing at, or, with the
    // mouse captured, the way the camera looks
    {
      const P = !this.leader ? this.troupe?.player : null;
      let elev = null;
      if (this.breath && (st === 'idle' || st === 'crouch' || st === 'air' || st === 'walk')) {
        const b = this.breath.at;
        elev = Math.atan2(b.y - (this.pos.y + 0.45 * this.size), Math.hypot(b.x - this.pos.x, b.z - this.pos.z));
      } else if (P && P.lookUp != null && (st === 'idle' || st === 'walk') && !a) elev = Math.asin(Math.max(-1, Math.min(1, P.lookUp)));
      if (elev != null) leanTo = Math.max(-0.45, Math.min(0.4, -elev * 0.5));
    }
    // watching a creator float off: face it, lean back to look up, point with the nearer arm
    let pointLocal = null, pointK = -1;
    if (this.pointAt && st === 'idle' && !a) {
      this.yawTo = Math.atan2(this.pointAt.x - this.pos.x, this.pointAt.z - this.pos.z);
      leanTo = -0.16;
      pointLocal = this.pointAt.clone().applyMatrix4((this._inv ??= new THREE.Matrix4()).copy(this.squash.matrixWorld).invert());
      pointK = this.pointArm ??= Math.random() < 0.5 ? 0 : 1; // each has a favourite pointing arm (facing it, the side would flicker)
    }
    if (this.dragged > 0) { this.dragged -= dt; leanTo += 0.28; }
    if (k_ === 'scratch') this.tiltTo = a.side ? 0.16 : -0.16;

    // squash & stretch: underdamped spring, stretch along vertical speed, keeps its volume
    const vy = (this.pos.y - this.prevY) / Math.max(dt, 1e-3);
    this.prevY = this.pos.y;
    if (st !== 'crouch') {
      this.sqV += (-55 * this.sq - 4.5 * this.sqV) * dt;
      this.sq += this.sqV * dt;
    }
    const stretch = airborne ? THREE.MathUtils.clamp(Math.abs(vy) * 0.08, 0, 0.32) : 0;
    this.stretchS += (stretch - this.stretchS) * Math.min(1, dt * 14);
    const breathRate = napping ? 1.4 : 2.4 + wob(T, 0.3, 0.17, 1) * 0.5;
    const breathe = st === 'idle' ? Math.sin(T * breathRate) * (napping ? 0.06 : 0.035) : 0;
    this.extraSqS = (this.extraSqS ?? 0) + (extraSq - (this.extraSqS ?? 0)) * Math.min(1, dt * 10);
    const sq = THREE.MathUtils.clamp(this.sq + breathe - this.stretchS + this.extraSqS, -0.45, 0.65);
    const sy = 1 - sq * 0.48, sxz = 1 / Math.sqrt(Math.max(0.3, sy));
    this.squash.scale.set(sxz * (1 + wob(T, 1.3, 0.7, 2) * 0.015), sy, sxz);

    // landing dip: sinks into the fluff and bobs back
    this.dipV += (-60 * this.dip - 8 * this.dipV) * dt;
    this.dip += this.dipV * dt;

    // head tilt spring + landing wobble + a little idle drift
    const idleDrift = st === 'idle' && !napping ? wob(T, 0.6, 0.23, 3) * 0.06 : 0;
    this.tiltV += ((this.tiltTo + idleDrift - this.tilt) * 40 - this.tiltV * 6) * dt;
    this.tilt += this.tiltV * dt;
    this.wobble *= Math.exp(-dt * 4);
    this.jiggle.rotation.z = this.tilt + Math.sin(T * 17) * this.wobble;
    this.jiggle.rotation.x = Math.sin(T * 13 + 1) * this.wobble * 0.6 + (st === 'idle' ? wob(T, 0.45, 0.31, 5) * 0.04 : 0);

    // lean / lie down on its back for naps
    this.leanAmt += (leanTo - this.leanAmt) * Math.min(1, dt * 8);
    this.lieV += (((napping && at > 0.3 ? 1 : 0) - this.lie) * 18 - this.lieV * 7) * dt;
    this.lie = THREE.MathUtils.clamp(this.lie + this.lieV * dt, -0.05, 1.05);
    const L = Math.max(0, this.lie);
    this.lift += (lift - this.lift) * Math.min(1, dt * 20);
    this.leanG.rotation.x = this.leanAmt * (1 - L) - 1.38 * L;
    this.leanG.position.set(0, 0.24 * L + this.lift + (k_ === 'sit' ? -0.05 : 0), 0.42 * L);

    // arms: springy directions with follow-through
    for (let k = 0; k < 2; k++) {
      const s = k === 0 ? -1 : 1;
      const tgt = new THREE.Vector3();
      let reach = 1;
      const sway = wob(T + k * 2.1, 1.1, 0.53, k) * 0.12;
      const toward = (v) => { const e = v.clone().sub(ARM_PIVOT[k]); reach = e.length() / ARM_LEN; return e; };
      const hold = this.hands.find((h) => h.k === k);
      const holdArm = !!hold && (st === 'idle' || st === 'crouch' || st === 'air' || st === 'walk');
      if (st === 'climb') {
        const ph = Math.sin(T * 9 + k * Math.PI);
        tgt.set(s * (0.35 + 0.15 * ph), 0.75 + 0.25 * ph, 0.55);
      } else if (pointK >= 0 && this.cheer && this.troupe?.watch) {
        tgt.set(s * (0.3 + 0.18 * Math.sin(T * 9 + k * Math.PI)), 0.95, 0.12); // both arms up, waving
        reach = 1.2;
      } else if (k === pointK) {
        tgt.copy(pointLocal).sub(ARM_PIVOT[k]); // straight at it
        reach = 1.28;
      } else if (holdArm) {
        // reach for the partner's hand (the meeting point between the two of them)
        const local = hold.p.clone().applyMatrix4((this._inv ??= new THREE.Matrix4()).copy(this.squash.matrixWorld).invert());
        tgt.copy(toward(local));
      } else if (st === 'walk') {
        tgt.set(s * 0.72, 0.0, Math.sin((this.walkPh ?? 0) + k * Math.PI) * 0.25); // arms out a little for balance, swinging with the steps
      } else if (st === 'bubble' || st === 'ascend') {
        tgt.set(s * 0.45, 0.85 + Math.sin(T * 3 + k) * 0.12, 0.1);
      } else if (airborne) {
        tgt.set(s * 0.72, 0.5 + sway, 0.05);
      } else if (st === 'crouch') {
        tgt.set(s * 0.55, -0.75, -0.3);
      } else if (k_ === 'rub' && at > 0.15 && at < a.dur - 0.2) {
        const e = toward(EYE[k]);
        const w = T * 11 + k * 1.7;
        e.x += Math.cos(w) * 0.035; e.y += Math.sin(w) * 0.035;
        tgt.copy(e);
      } else if (k_ === 'wave' && k === a.side && at > 0.25 && at < a.dur - 0.2) {
        tgt.set(s * (0.3 + 0.32 * Math.sin(at * 10)), 0.9, 0.2);
      } else if (k_ === 'yawn' && at > 0.3 && at < a.dur - 0.4) {
        tgt.set(s * 0.22, 1, -0.08); reach = 1.12;
      } else if (k_ === 'scratch' && k === a.side && at > 0.2 && at < a.dur - 0.2) {
        const e = toward(HEAD_TOP[k]);
        e.x += Math.sin(T * 16) * 0.03;
        tgt.copy(e);
      } else if (k_ === 'dance') {
        const up = Math.sin(at * 6 + k * Math.PI);
        tgt.set(s * 0.62, 0.35 + 0.55 * up, 0.2);
      } else if (k_ === 'pat' && at > 0.2) {
        tgt.set(s * 0.3, -0.5 + 0.28 * Math.sin(at * 13 + k * Math.PI), 0.8); reach = 1.12;
      } else if (k_ === 'sit') {
        tgt.set(s * 0.5, -0.8, 0.35);
      } else if (k_ === 'sneeze' && at < 1.0) {
        tgt.set(s * 0.45, 0.1, 0.7); // hands up in front, about to... achoo
      } else if (k_ === 'bounce') {
        tgt.set(s * 0.7, 0.35 + sway, 0.1);
      } else if (napping) {
        tgt.set(s * 0.85, 0.15, 0.4); // flopped out to the sides
      } else {
        tgt.set(s * 0.7, -0.66 + sway, 0.18 + sway * 0.5);
      }
      tgt.normalize();
      const dir = this.armDir[k], v = this.armVel[k];
      v.addScaledVector(tgt.sub(dir), this.armK[k] * dt).multiplyScalar(Math.exp(-dt * 9));
      dir.addScaledVector(v, dt).normalize();
      this.reach[k] += (THREE.MathUtils.clamp(reach * (this.creator ? 0.62 : 1), this.creator ? 0.5 : 0.8, holdArm ? 1.5 : 1.3) - this.reach[k]) * Math.min(1, dt * 10);

      let lx = 0, lz = 0;
      if (st === 'climb') lx = Math.sin(T * 9 + k * Math.PI) * 0.6;
      else if (st === 'walk') { lx = Math.sin((this.walkPh ?? 0) + k * Math.PI) * 0.32; lz = s * 0.1; } // tippy-tappy feet, short steps
      else if (napping) { lx = -0.5 + Math.sin(T * 0.8 + k) * 0.08; lz = s * 0.25; }
      else if (k_ === 'sit') { lx = -1.15; lz = s * 0.2; }
      else if (k_ === 'dance') lx = Math.max(0, Math.sin(at * 6 + k * Math.PI)) * -0.5;
      else if (airborne) { lx = -0.35; lz = s * 0.15; }
      this.legDir[k].copy(LEG_REST).applyEuler(new THREE.Euler(lx, 0, lz));
    }

    // eyes: blinks at uneven intervals (sometimes a double blink), plus whatever the act wants
    this.blink -= dt;
    if (this.blink <= 0) this.blink = Math.random() < 0.2 ? 0.32 : rand(1.8, 5.5);
    const shut = (this.blink < 0.12) || (this.blink > 0.2 && this.blink < 0.3);
    const wide = st === 'fall' ? 1.18 : 1;
    let open = shut ? 0.08 : wide;
    let mouth = st === 'fall' ? 1 : st === 'bubble' ? 0.35 + 0.35 * Math.sin(T * 0.9) : 0;
    if (k_ === 'rub') open = 0.15;
    if (napping && this.lie > 0.5) open = 0.06;
    if (k_ === 'yawn' && at > 0.35 && at < a.dur - 0.5) { open = 0.07; mouth = 1; }
    if (k_ === 'sit') open = shut ? 0.08 : 0.7;
    if (k_ === 'sneeze') { if (at < 0.95) { open = 0.35; mouth = 0.7; } else if (at < 1.3) open = 0.05; }
    if (k_ === 'scratch') open = shut ? 0.08 : 0.8;
    if (k_ === 'wave') mouth = 0.6;
    if (k_ === 'dance' || k_ === 'bounce') open = shut ? 0.08 : 0.85;
    if (st === 'emerge') { open = this.emergeT > 0.7 ? 1 : 0.05; mouth = this.emergeT > 0.7 ? 0.8 : 0; }
    if (st === 'frozen') { open = 1.2; mouth = 1; }
    if (st === 'ascend') { open = shut ? 0.08 : 0.9; mouth = 0.5 + 0.3 * Math.sin(T * 3); }
    if (pointK >= 0) { open = shut ? 0.08 : 1.12; mouth = 0.65; } // wide-eyed 'ooh'
    if (this.breath) { const b = this.breath.kind; open = b === 'blow' ? 0.45 : b === 'zap' ? 1.1 : 0.8; mouth = b === 'zap' ? 0.5 : 1.0; } // puffing it out
    if (this.troupe?.ring && st !== 'ascend') mouth = 0.35 + 0.35 * Math.abs(Math.sin(T * 5.2 + this.ph)); // singing
    if (this.dragged > 0 && st === 'air') { open = 1.15; mouth = 0.8; }
    for (let k = 0; k < 2; k++) this.eyeOpen[k] += (open - this.eyeOpen[k]) * Math.min(1, dt * (open < 0.5 ? 30 : 14));
    this.mouthO += (mouth - this.mouthO) * Math.min(1, dt * 8);

    if (this.creator) {
      this.baseCol ??= this.color.slice();
      const tc = this.targetCol ?? this.baseCol, m = this.dissolve || 0;
      const c = new THREE.Color(
        this.baseCol[0] + (tc[0] - this.baseCol[0]) * m, this.baseCol[1] + (tc[1] - this.baseCol[1]) * m, this.baseCol[2] + (tc[2] - this.baseCol[2]) * m,
      ).offsetHSL(Math.sin(T * 0.45) * 0.05, 0, Math.sin(T * 0.8) * 0.03);
      this.color = [c.r, c.g, c.b];
    }
    this.root.scale.setScalar(this.size * Math.max(0.02, this.grow));
    this.root.position.set(this.pos.x, this.pos.y + this.dip * this.size, this.pos.z);
    this.root.rotation.y = this.yaw + spinYaw;
  }
}

// ---------- the group ----------
// Friends line up behind the leader along its footsteps, zig-zagging sideways so each one stands diagonally
// next to its neighbours and can hold their hands: a little chain that follows the path the leader took.
const CHAIN_STEP = 0.4; // along the trail, per friend (world units)
const CHAIN_LAT = 0.28; // sideways zig-zag

export class Troupe {
  constructor(sim) {
    this.sim = sim;
    this.leader = new Creature(sim, { color: LEADER_COLOR, troupe: this });
    this.members = [this.leader];
    this.visited = new Set([0]);
    this.joined = new Set([0]); // clouds whose friend is with the group (the goal until then)
    this.crumbs = []; // the leader's landing spots, for friends to follow
    this.crumbBase = 0; // absolute index of crumbs[0]
    this.events = [];
    this.travelling = false;
    this.roamGoal = -1;
    this.greeter = null; // the newest friend, being said hello to
    this.holding = false;
    this.greetT = 0;
    this.slots = [];
    this.extras = []; // critters waiting out in the world (e.g. the friend frozen in the ice)
    this.finale = null; // once all ten are together: { danced: Set of island ids }
    this.ring = null; // the ring dance in progress
    this.newIslands = []; // clouds the creators conjured (ids from ISLANDS.length up)
  }

  // the first friend in the chain holds the leader's hand
  get buddy() { return this.members[1] ?? null; }

  // spots for friends 1..n-1 along the trail behind `head` (the leader's position or where it is about to land)
  chainSlots(head) {
    const L = this.leader;
    const pts = [new THREE.Vector3(head.x, 0, head.z)];
    for (let i = this.crumbs.length - 1; i >= 0 && pts.length < 80; i--) {
      const c = this.crumbs[i], last = pts[pts.length - 1];
      if (Math.hypot(c.x - last.x, c.z - last.z) > 0.05) pts.push(new THREE.Vector3(c.x, 0, c.z));
    }
    const back = new THREE.Vector3(-Math.sin(L.yaw), 0, -Math.cos(L.yaw));
    const out = [];
    for (let i = 1; i < this.members.length; i++) {
      const sTarget = i * CHAIN_STEP;
      let acc = 0, P = null, Tn = null;
      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j], b = pts[j + 1], len = Math.hypot(b.x - a.x, b.z - a.z);
        if (len < 1e-4) continue;
        if (acc + len >= sTarget) {
          const f = (sTarget - acc) / len;
          P = new THREE.Vector3(a.x + (b.x - a.x) * f, 0, a.z + (b.z - a.z) * f);
          Tn = new THREE.Vector3((a.x - b.x) / len, 0, (a.z - b.z) / len); // points toward the leader
          break;
        }
        acc += len;
      }
      if (!P) {
        // trail ran out: carry on straight behind
        const lastP = pts[pts.length - 1];
        let dir = back;
        if (pts.length > 1) {
          const a = pts[pts.length - 2], l = Math.hypot(lastP.x - a.x, lastP.z - a.z);
          if (l > 0.01) dir = new THREE.Vector3((lastP.x - a.x) / l, 0, (lastP.z - a.z) / l);
        }
        P = lastP.clone().addScaledVector(dir, sTarget - acc);
        Tn = dir.clone().negate();
      }
      out.push(P.add(new THREE.Vector3(Tn.z, 0, -Tn.x).multiplyScalar(i % 2 ? CHAIN_LAT : -CHAIN_LAT)));
    }
    return out;
  }

  // the leader's right-hand direction for a given facing
  static right(yaw) { return new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)); }

  // a hops off and pulls b (whose hand it holds) along a beat later
  tug(a, b) {
    const L = this.leader;
    const fwd = new THREE.Vector3(Math.sin(L.yaw + rand(-0.8, 0.8)), 0, Math.cos(L.yaw + rand(-0.8, 0.8)));
    const dist = rand(0.45, 0.9);
    const ta = a.pos.clone().addScaledVector(fwd, dist);
    const tb = b.pos.clone().addScaledVector(fwd, dist);
    if (a.surfaceTop(ta.x, ta.z) == null || b.surfaceTop(tb.x, tb.z) == null) { a.state = 'idle'; a.timer = rand(0.4, 1); return; }
    a.act = null; b.act = null;
    const yaw = Math.atan2(fwd.x, fwd.z);
    this.tugging = true;
    a.hopTo(ta.x, ta.z, rand(0.3, 0.45));
    this.tugging = false;
    a.yawTo = yaw;
    b.hopTo(tb.x, tb.z, rand(0.18, 0.28));
    b.timer = a.timer + rand(0.08, 0.14);
    b.hop.dur = a.hop.dur + 0.05;
    b.yawTo = yaw;
    b.dragged = 0.7;
  }

  get pos() { return this.leader.pos; }

  // ---- reactions forwarded to everyone ----
  blow(o, d, radius, strength, dt) { for (const m of this.members) m.blow(o, d, radius, strength, dt); }
  startle(p) { for (const m of this.members) m.startle(p); }

  // the leader started something the whole group likes to do together
  everyone(kind, from, extra = {}) {
    for (const m of this.members) {
      if (m === from || m.state !== 'idle' || m.act) continue;
      if (m.pos.distanceTo(from.pos) > 3) continue;
      if (kind === 'nap' && Math.random() < 0.25) continue;
      m.pendingAct = { kind, extra: { ...extra }, at: rand(0.15, 0.7) };
    }
  }
  leaderHopping() {
    const L = this.leader;
    if (!L.hop || this.ring) return;
    // everyone holding hands hops along too, each a beat after the one in front: the hop ripples down the chain
    const next = this.chainSlots(L.hop.p1);
    this.members.forEach((m, i) => {
      if (i === 0 || (this.tugging && i === 1)) return;
      if (m.state !== 'idle' || m.act?.kind === 'nap') return;
      if (m.act && m.act.kind !== 'look' && m.act.kind !== 'bounce') return;
      const t = next[i - 1];
      if (m.hands.length && t && m.surfaceTop(t.x, t.z) != null && Math.hypot(t.x - m.pos.x, t.z - m.pos.z) < 2.2) {
        m.act = null;
        if (!m.hopTo(t.x, t.z, L.hop.arc * rand(0.75, 0.95))) return;
        m.timer = L.timer + 0.06 * i + rand(0, 0.03);
        m.hop.dur = L.hop.dur + 0.03;
        m.yawTo = L.yawTo;
        m.dragged = 0.6;
        return;
      }
      // not linked up: just follow promptly, a beat apart
      m.act = null;
      m.timer = Math.min(m.timer, 0.08 + i * 0.06 + rand(0, 0.12));
    });
  }
  crumb(p) {
    const last = this.crumbs[this.crumbs.length - 1];
    if (last && last.distanceTo(p) < 0.35) return;
    this.crumbs.push(p.clone());
    if (this.crumbs.length > 120) { this.crumbs.shift(); this.crumbBase++; }
  }

  // where a friend should head next: its spot by the leader, or (when the leader is far) along its footsteps
  goalFor(m) {
    const L = this.leader;
    const idx = this.members.indexOf(m) - 1;
    const slot = this.slots[idx] ?? L.home.clone();
    const far = Math.hypot(m.pos.x - slot.x, m.pos.z - slot.z) > 1.8;
    const latest = this.crumbBase + this.crumbs.length - 1;
    if (!far || !this.crumbs.length) { m.crumbI = null; return slot; }
    if (m.crumbI == null || m.crumbI < this.crumbBase) {
      // pick up the trail at the crumb nearest to where it is
      let best = latest, bd = 1e9;
      this.crumbs.forEach((q, i) => { const d = Math.hypot(q.x - m.pos.x, q.z - m.pos.z); if (d < bd) { bd = d; best = this.crumbBase + i; } });
      m.crumbI = best;
    }
    let q = this.crumbs[m.crumbI - this.crumbBase];
    while (q && Math.hypot(q.x - m.pos.x, q.z - m.pos.z) < 0.45 && m.crumbI < latest) {
      m.crumbI++;
      q = this.crumbs[m.crumbI - this.crumbBase];
    }
    return q ?? slot;
  }

  // ---- route finding for the leader ----
  // walkable map: top surface height per column (NaN = no cloud to stand on)
  tops() {
    const sim = this.sim, { nx, nz, colTop: ct } = sim;
    const out = this._tops || (this._tops = new Float32Array(nx * nz));
    const { ny, dens, shell, noWalk } = sim;
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const c = x + nx * z;
      // the puzzle's rain cloud floats high over the gap: it's to rain from, not to walk on
      const cap = sim.rainHold[c] ? Math.min(ct[c], ((sim.warmTop ?? 99) - sim.min[1]) / sim.cell - 0.5) : ct[c];
      const t = ct[c] >= 0 ? colTop(sim, x, z, cap) : -1;
      let y = t >= 0 ? sim.min[1] + (t + 0.5) * sim.cell : NaN;
      if (t >= 0) {
        // a wall of storm shell at walking height blocks the way
        const ty = Math.floor(t);
        for (let k = Math.max(0, ty); k <= Math.min(ny - 1, ty + 2); k++) {
          const i = x + nx * (k + ny * z);
          if (shell[i] && dens[i] > 0.4) { y = NaN; break; }
        }
      }
      if (noWalk[c]) y = NaN;
      if (sim.extraSurface) {
        const e = sim.extraSurface(sim.min[0] + (x + 0.5) * sim.cell, sim.min[2] + (z + 0.5) * sim.cell);
        if (e != null) {
          // stand on the rainbow unless there's cloud just as high right there (a cloud floating far above doesn't count)
          const tb = colTop(sim, x, z, (e + 0.6 - sim.min[1]) / sim.cell - 0.5);
          const yb = tb >= 0 ? sim.min[1] + (tb + 0.5) * sim.cell : NaN;
          y = Number.isNaN(yb) || e > yb ? e : yb;
        }
      }
      out[c] = y;
    }
    return out;
  }

  // breadth-first search over walkable columns from the leader's spot
  bfs(tops, start) {
    const { nx, nz } = this.sim;
    const n = nx * nz;
    const dist = this._dist || (this._dist = new Int32Array(n));
    const par = this._par || (this._par = new Int32Array(n));
    const q = this._q || (this._q = new Int32Array(n));
    dist.fill(-1);
    const ok = (c) => !Number.isNaN(tops[c]);
    // prefer columns away from the very edge; the start is always allowed
    const safe = (c) => {
      const x = c % nx, z = (c / nx) | 0;
      return ok(c) && x > 0 && z > 0 && x < nx - 1 && z < nz - 1 && ok(c - 1) && ok(c + 1) && ok(c - nx) && ok(c + nx);
    };
    let h = 0, t = 0;
    dist[start] = 0; par[start] = -1; q[t++] = start;
    while (h < t) {
      const c = q[h++];
      const x = c % nx, z = (c / nx) | 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const X = x + dx, Z = z + dz;
        if (X < 0 || Z < 0 || X >= nx || Z >= nz) continue;
        const c2 = X + nx * Z;
        if (dist[c2] >= 0 || !safe(c2)) continue;
        if (ok(c) && Math.abs(tops[c2] - tops[c]) > 3.5) continue;
        dist[c2] = dist[c] + 1; par[c2] = c; q[t++] = c2;
      }
    }
    return { dist, par, reached: q.subarray(0, t) };
  }

  colOf(p) {
    const s = this.sim;
    const x = Math.round((p.x - s.min[0]) / s.cell - 0.5), z = Math.round((p.z - s.min[2]) / s.cell - 0.5);
    return Math.max(0, Math.min(s.nx - 1, x)) + s.nx * Math.max(0, Math.min(s.nz - 1, z));
  }
  colWorld(c) {
    const s = this.sim;
    return new THREE.Vector3(s.min[0] + ((c % s.nx) + 0.5) * s.cell, 0, s.min[2] + (((c / s.nx) | 0) + 0.5) * s.cell);
  }

  // returns { target } (next hop toward the goal), { wait } (gaze at an unreachable cloud), or null (potter about)
  navigate(L) {
    const sim = this.sim;
    this.waitingFor = -1;
    const tops = this.tops();
    const start = this.colOf(L.pos);
    const { dist, par, reached } = this.bfs(tops, start);
    const iof = sim.islandOf;
    const here = iof[start];
    // goal: the nearest reachable column of a cloud not yet visited
    let goal = -1, gd = 1e9;
    for (const c of reached) {
      const k = iof[c];
      if (k >= 0 && !this.joined.has(k) && dist[c] < gd) { gd = dist[c]; goal = c; }
    }
    if (goal < 0) {
      if (this.joined.size >= ISLANDS.length) {
        // seen them all: wander along any path to some other cloud now and then
        if (this.roamGoal < 0 || this.roamGoal === here || Math.random() < 0.01) {
          const others = [...new Set([...reached].map((c) => iof[c]).filter((k) => k >= 0 && k !== here))];
          this.roamGoal = others.length && Math.random() < 0.5 ? pick(others) : -1;
        }
        if (this.roamGoal >= 0) {
          const I = ISLANDS[this.roamGoal];
          for (const c of reached) {
            if (iof[c] !== this.roamGoal) continue;
            const w = this.colWorld(c), d = Math.hypot(w.x - I.x, w.z - I.z);
            if (d < gd) { gd = d; goal = c; }
          }
        }
        if (goal < 0) { this.travelling = false; return null; }
      } else {
        // the next new cloud is out of reach: go to the spot closest to the nearest one and wait there
        let tgt = null, td = 1e9, tk = -1;
        ISLANDS.forEach((I, k) => {
          if (this.joined.has(k)) return;
          const d = Math.hypot(I.x - L.pos.x, I.z - L.pos.z);
          if (d < td) { td = d; tgt = I; tk = k; }
        });
        let best = -1, bd = 1e9;
        for (const c of reached) {
          const w = this.colWorld(c), d = Math.hypot(w.x - tgt.x, w.z - tgt.z);
          if (d < bd) { bd = d; best = c; }
        }
        this.travelling = false;
        const bw = best >= 0 ? this.colWorld(best) : null;
        if (!bw || Math.hypot(bw.x - L.pos.x, bw.z - L.pos.z) < 1.2) { this.waitingFor = tk; return { wait: new THREE.Vector3(tgt.x, 0, tgt.z) }; }
        goal = best;
      }
    }
    // walk back from the goal; hop to the furthest point of the route within reach
    const route = [];
    for (let c = goal; c >= 0 && route.length < 4000; c = par[c]) route.push(c);
    route.reverse();
    let pickC = route[Math.min(route.length - 1, 1)];
    const reachD = rand(0.9, 1.4);
    for (const c of route) {
      const w = this.colWorld(c);
      if (Math.hypot(w.x - L.pos.x, w.z - L.pos.z) > reachD) break;
      pickC = c;
    }
    this.travelling = route.length > 3;
    const w = this.colWorld(pickC);
    w.x += rand(-0.1, 0.1); w.z += rand(-0.1, 0.1);
    if (Math.hypot(w.x - L.pos.x, w.z - L.pos.z) < 0.2) return null;
    return { target: w };
  }

  // ---- the finale: a ring dance on every cloud, each one conjuring a new cloud ----
  // which island a column's top belongs to (high-layer clouds first)
  islandAt(c, y) {
    const sim = this.sim;
    if (y > sim.highSplit - 0.6 && sim.islandOfHigh[c] >= 0) return sim.islandOfHigh[c];
    return sim.islandOf[c];
  }
  islandInfo(k) { return k < ISLANDS.length ? ISLANDS[k] : this.newIslands[k - ISLANDS.length]; }

  // next hop toward the nearest reachable cloud not danced on yet
  navigateTour(L) {
    const tops = this.tops();
    const start = this.colOf(L.pos);
    const { dist, par, reached } = this.bfs(tops, start);
    let goal = -1, gd = 1e9;
    for (const c of reached) {
      const k = this.islandAt(c, tops[c]);
      if (k >= 0 && !this.finale.danced.has(k) && dist[c] < gd) { gd = dist[c]; goal = c; }
    }
    if (goal < 0) return null;
    const route = [];
    for (let c = goal; c >= 0 && route.length < 4000; c = par[c]) route.push(c);
    route.reverse();
    let pickC = route[Math.min(route.length - 1, 1)];
    const reachD = rand(0.9, 1.4);
    for (const c of route) {
      const w = this.colWorld(c);
      if (Math.hypot(w.x - L.pos.x, w.z - L.pos.z) > reachD) break;
      pickC = c;
    }
    const w = this.colWorld(pickC);
    return Math.hypot(w.x - L.pos.x, w.z - L.pos.z) < 0.2 ? null : w;
  }

  // is there a flat, open circle of cloud here big enough for everyone to dance round?
  // (every spot on and just outside the ring: cloud underfoot, level with the middle, nothing overhead)
  roomToDance(c) {
    const L = this.leader, sim = this.sim, n = this.members.length;
    const R = Math.max(0.75, (n * 0.62) / (Math.PI * 2));
    const h0 = L.surface(c.x, c.z, c.y + SINK + 0.6);
    if (h0 == null) return false;
    const clearAbove = (x, z, h) => {
      for (let dy = 0.9; dy <= 2.8; dy += 0.3) if (densAt(sim, x, h + dy, z) > SURF * 0.8) return false; // (the fluffy fringe right on top doesn't count)
      return true;
    };
    if (!clearAbove(c.x, c.z, h0)) return false;
    for (const r of [R * 0.5, R, R + 0.45]) for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2, x = c.x + Math.sin(a) * r, z = c.z + Math.cos(a) * r;
      if (offLimits(sim, x, z)) return false;
      const h = L.surface(x, z, h0 + 0.6);
      if (h == null || Math.abs(h - h0) > 0.6) return false;
      if (!clearAbove(x, z, h)) return false;
    }
    return true;
  }

  startRing(k, at = null) {
    const L = this.leader, I = k >= 0 ? this.islandInfo(k) : null;
    // dance near the middle of the cloud if there's room there
    const c = at ? at.clone() : L.pos.clone();
    const toward = I ? new THREE.Vector3(I.x - c.x, 0, I.z - c.z) : new THREE.Vector3();
    const dl = toward.length();
    if (dl > 0.1 && !at) {
      const step = Math.min(dl, 1.5);
      const cx = c.x + (toward.x / dl) * step, cz = c.z + (toward.z / dl) * step;
      if (L.surfaceTop(cx, cz) != null) { c.x = cx; c.z = cz; }
    }
    this.ring = { k, c, t: 0, rot: rand(0, Math.PI * 2), beat: 1.4, summoned: false, dur: 10.5 };
    for (const m of this.members) { m.act = null; m.pendingAct = null; }
    this.events.push({ kind: 'sing', on: true });
  }

  // played as Fluffy: dance when you like (once all ten are found and some friends are close by)
  canDance() {
    const L = this.leader;
    if (!this.finale || this.ring || this.watch) return false;
    if (L.state !== 'idle' && L.state !== 'walk') return false;
    const near = this.members.filter((m) => m !== L && m.state !== 'bubble' && Math.hypot(m.pos.x - L.pos.x, m.pos.z - L.pos.z) < 8).length;
    return near >= Math.min(2, this.members.length - 1);
  }
  // returns true when the dance starts, 'room' when there isn't a flat open space for the ring here
  dance() {
    if (!this.canDance()) return false;
    const L = this.leader;
    const k = this.islandAt(this.colOf(L.pos), L.pos.y);
    // right here, or a little way toward the middle of the cloud
    const spots = [L.pos.clone()];
    if (k >= 0) {
      const I = this.islandInfo(k), d = Math.hypot(I.x - L.pos.x, I.z - L.pos.z);
      if (d > 0.1) for (const st of [0.8, 1.5]) spots.push(new THREE.Vector3(L.pos.x + (I.x - L.pos.x) / d * Math.min(d, st), L.pos.y, L.pos.z + (I.z - L.pos.z) / d * Math.min(d, st)));
    }
    const c = spots.find((p) => this.roomToDance(p));
    if (!c) return 'room';
    L.state = 'idle'; L.timer = 0.1;
    this.startRing(k, c);
    return true;
  }

  ringSlot(i, n) {
    const r = this.ring, R = Math.max(0.75, (n * 0.62) / (Math.PI * 2));
    const a = r.rot + (i / n) * Math.PI * 2;
    return new THREE.Vector3(r.c.x + Math.sin(a) * R, 0, r.c.z + Math.cos(a) * R);
  }

  updateRing(dt) {
    const r = this.ring;
    r.t += dt;
    const n = this.members.length;
    // on every beat, the whole ring hops round together, holding hands, facing the middle
    if (r.t >= r.beat) {
      r.beat += 0.62;
      if (r.t > 1.6) r.rot += (Math.PI * 2) / n * 0.5;
      this.members.forEach((m, i) => {
        if (m.state !== 'idle') return;
        const slot = this.ringSlot(i, n);
        const d = Math.hypot(slot.x - m.pos.x, slot.z - m.pos.z);
        let tx = slot.x, tz = slot.z;
        if (d > 1.5) { tx = m.pos.x + ((slot.x - m.pos.x) / d) * 1.3; tz = m.pos.z + ((slot.z - m.pos.z) / d) * 1.3; }
        if (m.surfaceTop(tx, tz) == null) return;
        m.act = null;
        if (m.hopTo(tx, tz, d > 1.5 ? undefined : 0.28)) {
          m.timer = rand(0.02, 0.06);
          m.yawTo = Math.atan2(r.c.x - tx, r.c.z - tz);
        }
      });
    }
    // a few beats in, a cloud creator rises from the middle of the ring
    // a creator rises only the first time anyone dances on a cloud
    if (!r.summoned && r.t > 6) { r.summoned = true; if (r.k >= 0 && !this.finale.danced.has(r.k)) { this.finale.danced.add(r.k); this.summonCreator(r); } }
    if (r.t > r.dur) {
      if (r.k >= 0) this.finale.danced.add(r.k);
      this.ring = null;
      this.events.push({ kind: 'sing', on: false });
      for (const m of this.members) if (m.state === 'idle') m.timer = rand(0.2, 1.0);
    }
  }

  summonCreator(r) {
    const sim = this.sim, here = this.islandInfo(r.k);
    // a spot for the new cloud: near this one, floating high above everything, clear of other high clouds
    let isl = null;
    for (let t = 0; t < 60 && !isl; t++) {
      const a = rand(0, Math.PI * 2), d = rand(9, 15);
      const R = rand(4.6, 5.6);
      const x = here.x + Math.sin(a) * d, z = here.z + Math.cos(a) * d;
      const m = R + 3;
      if (x < sim.min[0] + m || z < sim.min[2] + m || x > sim.min[0] + sim.size[0] - m || z > sim.min[2] + sim.size[2] - m) continue;
      if (this.newIslands.some((o) => Math.hypot(o.x - x, o.z - z) < o.R + R + 2)) continue;
      const n = this.newIslands.length;
      const col = new THREE.Color().setHSL((0.13 + n * 0.618) % 1, 0.75, 0.72);
      isl = { name: 'new' + n, x, z, R, H: 5.6, Y: sim.highSplit - 0.4 + rand(0, 0.8), seed: 101 + n * 7, col: [col.r, col.g, col.b] };
    }
    if (!isl) return;
    const top = this.leader.surfaceTop(r.c.x, r.c.z) ?? r.c.y;
    const from = this.islandInfo(r.k).col;
    const cr = new Creature(sim, { color: from.slice(), troupe: this, leader: this.leader, pos: new THREE.Vector3(r.c.x, top - 0.6, r.c.z) });
    cr.size = 0.95;
    cr.baseCol = from.slice(); // the colour of the cloud it rose from...
    cr.targetCol = isl.col;    // ...becoming its new cloud's colour as it dissolves
    cr.variant = 1;
    cr.creator = true;
    cr.state = 'emerge';
    cr.emergeT = 0;
    cr.grow = 0.02;
    cr.island = isl;
    cr.ascendTo = new THREE.Vector3(isl.x, isl.Y + isl.H * 0.3, isl.z); // into the middle of where its cloud will be
    this.extras.push(cr);
    this.events.push({ kind: 'sparkle', pos: new THREE.Vector3(r.c.x, top + 0.5, r.c.z) });
    this.events.push({ kind: 'creatorUp', cr, center: r.c.clone() });
  }

  // a creator reached its spot: it pops into a brand-new cloud
  popCreator(cr) {
    const id = ISLANDS.length + this.newIslands.length;
    this.newIslands.push(cr.island);
    this.sim.addIsland(cr.island, id, cr.pos); // grows outward from the creator as it dissolves
    this.events.push({ kind: 'newCloud', pos: cr.pos.clone().add(new THREE.Vector3(0, 0.4, 0)) });
  }

  // ---- friends ----
  // A friend left far behind (stuck, or still in a bubble back there) while you weren't looking just turns
  // up again in its place behind the leader, puffing up out of the cloud there.
  catchUp(dt, env) {
    const L = this.leader, cam = env.cam;
    if (!cam || this.ring || this.watch) return;
    const seen = (v) => {
      const q = v.clone().add(new THREE.Vector3(0, 0.4, 0)).project(cam);
      return q.z < 1 && Math.abs(q.x) < 1.08 && Math.abs(q.y) < 1.08;
    };
    this.members.forEach((m, i) => {
      if (m === L || m.state === 'emerge') { m.lostT = 0; return; }
      const far = Math.hypot(m.pos.x - L.pos.x, m.pos.z - L.pos.z) > 9 || Math.abs(m.pos.y - L.pos.y) > 6;
      m.lostT = far && !seen(m.pos) ? (m.lostT ?? 0) + dt : 0;
      if (m.lostT < 2.5) return;
      // somewhere near the leader the camera can't see right now (closest to the camera side first, so it
      // trails in behind); if every nearby spot is in view, wait until the player looks away
      const cands = [];
      for (const r of [1.2, 1.7, 2.3, 3.0]) for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2, x = L.pos.x + Math.sin(ang) * r, z = L.pos.z + Math.cos(ang) * r;
        cands.push({ x, z, d: Math.hypot(x - cam.position.x, z - cam.position.z) + r * 0.3 });
      }
      cands.sort((p, q) => p.d - q.d);
      let spot = null;
      for (const c of cands) {
        const top = L.surfaceTop(c.x, c.z);
        if (top == null || Math.abs(top - SINK - L.pos.y) > 1.5) continue;
        if (seen(new THREE.Vector3(c.x, top - SINK, c.z))) continue;
        spot = { x: c.x, z: c.z, top };
        break;
      }
      if (!spot) return;
      const { x, z, top } = spot;
      m.lostT = 0;
      m.bubble = null; m.act = null; m.hop = null; m.climb = null; m.afterHop = null;
      m.vel.set(0, 0, 0);
      m.pos.set(x, top - SINK - 0.45, z);
      m.home.set(x, top - SINK, z);
      m.yaw = m.yawTo = Math.atan2(L.pos.x - x, L.pos.z - z);
      m.state = 'emerge';
      m.emergeT = 0.85; // just the tail of a puff, a quarter second, in case it's glimpsed
      m.grow = 0.6;
    });
  }

  // the middle of island k's own cloud, on its surface (where its friend will appear): for the beacon sparkles
  islandBeacon(k) {
    this._beacon ??= [];
    if (this._beacon[k]) return this._beacon[k];
    const sim = this.sim, b0 = sim.base0 ?? sim.base, I = ISLANDS[k];
    const g = sim.toGrid([I.x, 0, I.z]), x = Math.round(g[0]), z = Math.round(g[2]);
    let y = I.Y + I.H * 0.6;
    for (let gy = sim.ny - 1; gy >= 0; gy--) if (b0[x + sim.nx * (gy + sim.ny * z)] > SURF) { y = sim.min[1] + (gy + 0.5) * sim.cell; break; }
    return (this._beacon[k] = new THREE.Vector3(I.x, y + 0.2, I.z));
  }

  // is the leader standing on an island's own cloud (as generated), rather than on a path built above it?
  onOwnCloud(L) {
    const sim = this.sim, b0 = sim.base0;
    if (!b0) return true;
    const g = sim.toGrid([L.pos.x, L.pos.y, L.pos.z]), x = Math.round(g[0]), z = Math.round(g[2]);
    if (x < 0 || z < 0 || x >= sim.nx || z >= sim.nz) return false;
    for (let y = sim.ny - 1; y >= 0; y--) {
      if (b0[x + sim.nx * (y + sim.ny * z)] > SURF) {
        const top = sim.min[1] + (y + 0.5) * sim.cell;
        return L.pos.y + SINK <= top + 0.6; // feet within half a unit or so of the island's own surface
      }
    }
    return false;
  }

    friendLanded(m) {
    const L = this.leader;
    // the leader turns to say hello, the newcomer waves back; the others celebrate
    this.greeter = m;
    this.greetT = rand(8, 12);
    L.act = null;
    if (L.state === 'idle') { L.yawTo = Math.atan2(m.pos.x - L.pos.x, m.pos.z - L.pos.z); L.startAct('wave', { balloon: m, told: true }); }
    m.yawTo = Math.atan2(L.pos.x - m.pos.x, L.pos.z - m.pos.z);
    m.pendingAct = { kind: 'wave', extra: { balloon: L, told: true }, at: 0.5 };
    for (const o of this.members) if (o !== m && o !== L && o.state === 'idle' && !o.act) o.startAct(Math.random() < 0.5 ? 'bounce' : 'dance');
    this.events.push({ kind: 'joy' });
  }

  // which hand reaches toward a neighbour (the free one on that side, else the other)
  armToward(a, b) {
    const side = b.pos.clone().sub(a.pos).dot(Troupe.right(a.yaw)) > 0 ? 1 : 0;
    return a.hands.some((h) => h.k === side) ? 1 - side : side;
  }

  // who holds whose hand this frame: each neighbouring pair in the chain that's close and not busy
  updateHands() {
    for (const m of this.members) m.hands = [];
    if (this.watch) { this.holding = false; return; }
    const free = (m) => (m.state === 'idle' || m.state === 'crouch' || m.state === 'air')
      && (!m.act || m.act.kind === 'look' || m.act.kind === 'bounce');
    let n = 0;
    const ring = !!this.ring, M = this.members.length;
    for (let i = 1; i < M + (ring && M > 2 ? 1 : 0); i++) {
      const a = this.members[i - 1], b = this.members[i % M];
      if (b.state === 'emerge' || !free(a) || !free(b)) continue;
      if (Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z) > (ring ? 1.25 : 0.95) || Math.abs(b.pos.y - a.pos.y) > 0.8) continue;
      const ka = this.armToward(a, b), kb = this.armToward(b, a);
      const pa = a.squash.localToWorld(ARM_PIVOT[ka].clone()), pb = b.squash.localToWorld(ARM_PIVOT[kb].clone());
      const mid = pa.add(pb).multiplyScalar(0.5);
      mid.y -= 0.06 * a.size;
      a.hands.push({ k: ka, p: mid });
      b.hands.push({ k: kb, p: mid.clone() });
      n++;
    }
    this.holding = n > 0;
  }

  update(dt, time, env) {
    const L = this.leader;
    this.greetT = Math.max(0, this.greetT - dt);
    this.slots = this.chainSlots(L.home).map((sl, i) => {
      if (L.surfaceTop(sl.x, sl.z) != null) return sl;
      for (let k = 0; k < 16; k++) {
        const a = (i * 2.4 + k * 0.9), r = 0.6 + (k % 4) * 0.3;
        const x = L.home.x + Math.sin(a) * r, z = L.home.z + Math.cos(a) * r;
        if (L.surfaceTop(x, z) != null) return new THREE.Vector3(x, 0, z);
      }
      return L.home.clone();
    });
    this.catchUp(dt, env);
    this.updateHands();
    // reached a cloud for the first time: a friend of that colour drifts down to join
    if (L.state === 'idle' || L.state === 'walk') {
      const k = this.sim.islandOf[this.colOf(L.pos)];
      // ...standing on that cloud itself, not on a path you've built over it
      if (k >= 0 && !this.joined.has(k) && this.onOwnCloud(L)) {
        this.visited.add(k);
        const resident = this.extras.find((e) => e.residentOf === k);
        const res = resident && resident.state !== 'frozen' ? resident : null;
        if (resident && !res) { /* still frozen: nothing to collect yet */ } else if (res) {
          this.joined.add(k);
          // a friend already lives here (the thawed one): it joins the group
          this.extras.splice(this.extras.indexOf(res), 1);
          res.resident = false;
          res.leader = L;
          res.act = null;
          this.members.push(res);
          this.friendLanded(res);
          this.events.push({ kind: 'sparkle', pos: res.pos.clone().add(new THREE.Vector3(0, 0.4, 0)) });
        } else if (this.members.length < 10) {
          this.joined.add(k);
          // materialise out of the cloud right beside the leader (or wherever there is cloud nearby)
          let spot = null;
          for (let t = 0; t < 12 && !spot; t++) {
            const a = L.yaw + (t === 0 ? -Math.PI / 2 : rand(-Math.PI, Math.PI)), r = t === 0 ? 0.8 : rand(0.6, 1.3);
            const x = L.pos.x + Math.sin(a) * r, z = L.pos.z + Math.cos(a) * r, top = L.surfaceTop(x, z);
            if (top != null) spot = new THREE.Vector3(x, top - SINK - 0.45, z);
          }
          spot ??= L.pos.clone();
          const f = new Creature(this.sim, { color: ISLANDS[k].col, troupe: this, leader: L, pos: spot });
          f.state = 'emerge';
          f.emergeT = 0;
          f.grow = 0.02;
          f.arriving = true;
          f.yaw = f.yawTo = Math.atan2(L.pos.x - spot.x, L.pos.z - spot.z);
          f.home.copy(spot);
          this.members.push(f);
          L.act = null;
          L.yawTo = Math.atan2(spot.x - L.pos.x, spot.z - L.pos.z);
          L.state = 'idle'; L.timer = 2.5; // stops to watch
          this.greetT = 12;
          this.events.push({ kind: 'swell', pos: spot.clone() });
          this.events.push({ kind: 'sparkle', pos: spot.clone().add(new THREE.Vector3(0, 0.4, 0)) });
          this.events.push({ kind: 'sparkle', pos: spot.clone().add(new THREE.Vector3(0, 0.6, 0)), delay: 0.7 });
        }
      }
    }
    // all ten together: the finale begins
    if (!this.finale && this.joined.size >= ISLANDS.length) {
      this.finale = { danced: new Set() };
      this.events.push({ kind: 'hint', text: 'All ten together! Time to dance on every cloud…' });
    }
    if (this.ring) this.updateRing(dt);
    // a creator on its way up: everyone watches and points at it
    const show = this.extras.find((e) => e.creator && (e.state === 'emerge' || e.state === 'ascend' || e.state === 'dissolve'));
    this.watch = !this.ring && show ? show : null;
    if (this.player) {
      // nearest cloud not joined yet, if it's close: that's the one they're trying to reach
      let tk = -1, td = 26;
      ISLANDS.forEach((I, k) => { if (!this.joined.has(k)) { const d = Math.hypot(I.x - L.pos.x, I.z - L.pos.z); if (d < td) { td = d; tk = k; } } });
      this.waitingFor = tk;
      this.player.still += dt;
    }
    const nudge = !this.watch && !this.ring && this.waitingFor >= 0 && this.nudgeFor ? this.nudgeFor(this.waitingFor) : null;
    this.members.forEach((m, i) => {
      m.cheer = i % 2 === 1; // while watching a creator: half point, half wave both arms
      if (this.watch) m.pointAt = show.pos.clone().add(new THREE.Vector3(0, 0.5 * show.size * show.grow, 0));
      else if (m === L && m.breath && (m.breath.kind === 'rain' || m.breath.kind === 'zap')) m.pointAt = m.breath.at;
      else if (nudge && m.state === 'idle' && m !== (this.player ? L : null) && Math.sin(time * 0.9 + i * 1.7) > 0.35) m.pointAt = nudge; // 'up there!'
      else m.pointAt = null;
    });
    for (const m of this.extras.slice()) {
      m.update(dt, time, env);
      for (const e of m.events) if (e.kind !== 'hop' && e.kind !== 'poof') this.events.push(e);
      m.events.length = 0;
      if (m.state === 'dissolve' && !m.islandMade) { m.islandMade = true; this.popCreator(m); }
      if (m.state === 'popped') this.extras.splice(this.extras.indexOf(m), 1);
    }
    for (const m of this.members) {
      if (m.pendingAct) {
        m.pendingAct.at -= dt;
        if (m.pendingAct.at <= 0) {
          const pa = m.pendingAct;
          m.pendingAct = null;
          if (m.state === 'idle' && !m.act) m.startAct(pa.kind, pa.extra);
        }
      }
      m.update(dt, time, env);
      for (const e of m.events) this.events.push(e);
      m.events.length = 0;
    }
  }

  writeUniforms(u) {
    const all = this.members.concat(this.extras).slice(0, 12);
    const n = all.length;
    u.uCrN.value = n;
    let cx = 0, cy = 0, cz = 0;
    const spheres = all.map((m, k) => m.writeUniforms(u, k));
    for (const [c] of spheres) { cx += c.x; cy += c.y; cz += c.z; }
    const g = new THREE.Vector3(cx / n, cy / n, cz / n);
    let r = 0;
    for (const [c, rad] of spheres) r = Math.max(r, c.distanceTo(g) + rad);
    u.uCrGroup.value.set(g.x, g.y, g.z, r + 0.05);
  }
}
