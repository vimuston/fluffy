import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

export class Rain {
  constructor(scene, max = 12000) {
    this.max = max;
    this.count = 0;
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.pos = new Float32Array(max * 6);
    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    geo.setDrawRange(0, 0);
    this.mat = new THREE.LineBasicMaterial({ color: new THREE.Color('#e9d6ff'), transparent: true, opacity: 0.55, depthWrite: false });
    this.mesh = new THREE.LineSegments(geo, this.mat);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }
  spawn(x, y, z, wind) {
    if (this.count >= this.max) return;
    const i = this.count++ * 3;
    this.p[i] = x; this.p[i + 1] = y; this.p[i + 2] = z;
    this.v[i] = wind + (Math.random() - 0.5) * 0.4;
    this.v[i + 1] = -(13 + Math.random() * 5);
    this.v[i + 2] = (Math.random() - 0.5) * 0.4;
  }
  update(dt, groundY) {
    const { p, v, pos } = this;
    let n = this.count;
    for (let k = 0; k < n; k++) {
      const i = k * 3;
      p[i] += v[i] * dt; p[i + 1] += v[i + 1] * dt; p[i + 2] += v[i + 2] * dt;
      if (p[i + 1] < groundY) {
        n--;
        const j = n * 3;
        p[i] = p[j]; p[i + 1] = p[j + 1]; p[i + 2] = p[j + 2];
        v[i] = v[j]; v[i + 1] = v[j + 1]; v[i + 2] = v[j + 2];
        k--;
        continue;
      }
      const o = k * 6, s = 0.045;
      pos[o] = p[i]; pos[o + 1] = p[i + 1]; pos[o + 2] = p[i + 2];
      pos[o + 3] = p[i] - v[i] * s; pos[o + 4] = p[i + 1] - v[i + 1] * s; pos[o + 5] = p[i + 2] - v[i + 2] * s;
    }
    this.count = n;
    this.mesh.geometry.setDrawRange(0, n * 2);
    this.attr.needsUpdate = true;
  }
}

function jagged(a, b, levels, rough) {
  let pts = [a.clone(), b.clone()];
  let amp = a.distanceTo(b) * rough;
  for (let l = 0; l < levels; l++) {
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const m = pts[i].clone().lerp(pts[i + 1], 0.5 + (Math.random() - 0.5) * 0.2);
      m.x += (Math.random() - 0.5) * amp;
      m.y += (Math.random() - 0.5) * amp * 0.5;
      m.z += (Math.random() - 0.5) * amp;
      out.push(m, pts[i + 1]);
    }
    pts = out;
    amp *= 0.55;
  }
  return pts;
}

export class Lightning {
  constructor(scene) {
    this.scene = scene;
    this.bolts = [];
    this.flash = 0;
    this.flashPos = new THREE.Vector3(0, -100, 0);
    this.resolution = new THREE.Vector2(1, 1);
  }
  setResolution(w, h) {
    this.resolution.set(w, h);
    for (const b of this.bolts) for (const m of b.mats) m.resolution.set(w, h);
  }
  makeLine(points, width, color, opacity) {
    const geo = new LineGeometry();
    geo.setPositions(points.flatMap((p) => [p.x, p.y, p.z]));
    const mat = new LineMaterial({
      color, linewidth: width, transparent: true, opacity, depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    mat.resolution.copy(this.resolution);
    const line = new Line2(geo, mat);
    line.computeLineDistances();
    line.frustumCulled = false;
    return { line, mat, geo };
  }
  strike(start, end, dpr = 1) {
    const main = jagged(start, end, 6, 0.35);
    const parts = [main];
    const branches = 2 + ((Math.random() * 4) | 0);
    for (let k = 0; k < branches; k++) {
      const i = 1 + ((Math.random() * main.length * 0.65) | 0);
      const a = main[i];
      const len = 1.5 + Math.random() * 4;
      const dir = new THREE.Vector3(Math.random() - 0.5, -0.6 - Math.random() * 0.6, Math.random() - 0.5).normalize();
      parts.push(jagged(a, a.clone().addScaledVector(dir, len), 4, 0.4));
    }
    const group = new THREE.Group();
    const mats = [], geos = [];
    parts.forEach((pts, j) => {
      const core = this.makeLine(pts, (j === 0 ? 2.6 : 1.4) * dpr, new THREE.Color(1.0, 0.95, 1.0).multiplyScalar(3), 1);
      const glow = this.makeLine(pts, (j === 0 ? 16 : 8) * dpr, new THREE.Color(1.0, 0.5, 0.85), 0.35);
      group.add(glow.line, core.line);
      mats.push(core.mat, glow.mat); geos.push(core.geo, glow.geo);
    });
    this.scene.add(group);
    this.bolts.push({ group, mats, geos, age: 0, life: 0.55 + Math.random() * 0.3, seed: Math.random() * 10 });
    this.flashPos.copy(start).lerp(end, 0.15);
    this.flash = 1.4;
  }
  // in-cloud sheet flash with no visible bolt
  sheet(pos) {
    this.flashPos.copy(pos);
    this.flash = Math.max(this.flash, 0.9);
  }
  update(dt) {
    let strobe = 0;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.age += dt;
      const t = b.age / b.life;
      if (t >= 1) {
        this.scene.remove(b.group);
        b.mats.forEach((m) => m.dispose()); b.geos.forEach((g) => g.dispose());
        this.bolts.splice(i, 1);
        continue;
      }
      // flicker: a few re-strokes, then fade
      const f = (Math.sin(b.age * 70 + b.seed) > -0.3 ? 1 : 0.15) * (1 - t) * (1 - t);
      b.group.visible = f > 0.05;
      b.mats.forEach((m, j) => (m.opacity = (j % 2 ? 0.35 : 1) * f));
      strobe = Math.max(strobe, f);
    }
    this.flash = Math.max(this.flash * Math.exp(-dt * 7), strobe * 1.2);
  }
}
