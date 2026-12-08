import * as THREE from 'three';

// What Fluffy blows out while using a tool: a stream of soft motes from the mouth to where you point.
// Wind is quick pale streaks, cloud is fat pink puffs, rain is little blue drops, lightning is a
// crackle of yellow sparks.
const MAX = 900;

const STYLE = {
  blow: { col: [0.95, 0.97, 1.0], size: [0.10, 0.22], speed: 16, rate: 220, alpha: 0.5, jitter: 0.25 },
  condense: { col: [1.0, 0.82, 0.93], size: [0.25, 0.5], speed: 8, rate: 120, alpha: 0.75, jitter: 0.35 },
  path: { col: [1.0, 0.86, 0.95], size: [0.22, 0.42], speed: 8, rate: 120, alpha: 0.75, jitter: 0.2 },
  rain: { col: [0.62, 0.76, 1.0], size: [0.07, 0.13], speed: 11, rate: 200, alpha: 0.85, jitter: 0.3 },
  zap: { col: [1.0, 0.93, 0.5], size: [0.06, 0.14], speed: 30, rate: 0, alpha: 1.0, jitter: 0.5 },
};

const vert = /* glsl */ `
attribute float aLife; attribute float aSize; attribute vec4 aColor;
uniform float uScale;
varying float vLife; varying vec4 vColor;
void main() {
  vLife = aLife; vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float grow = 0.6 + 0.8 * (1.0 - aLife);
  gl_PointSize = aLife > 0.0 ? aSize * grow * uScale / -mv.z : 0.0;
}`;
const frag = /* glsl */ `
varying float vLife; varying vec4 vColor;
void main() {
  vec2 q = gl_PointCoord - 0.5;
  float r = length(q) * 2.0;
  if (r > 1.0 || vLife <= 0.0) discard;
  float a = (1.0 - r * r) * vColor.a * smoothstep(0.0, 0.25, vLife) * smoothstep(1.0, 0.85, vLife);
  gl_FragColor = vec4(vColor.rgb * a, a);
}`;

export class Breath {
  constructor(scene) {
    this.p = new Float32Array(MAX * 3);
    this.v = new Float32Array(MAX * 3);
    this.life = new Float32Array(MAX);
    this.dur = new Float32Array(MAX);
    this.size = new Float32Array(MAX);
    this.col = new Float32Array(MAX * 4);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.p, 3));
    this.geo.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vert, fragmentShader: frag, uniforms: { uScale: { value: 600 } },
      transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
    this.next = 0;
    this.acc = 0;
    this.alive = 0;
  }

  spawn(o, dir, len, st) {
    const i = this.next; this.next = (this.next + 1) % MAX;
    const j = st.jitter;
    const d = new THREE.Vector3(dir.x + (Math.random() - 0.5) * j, dir.y + (Math.random() - 0.5) * j, dir.z + (Math.random() - 0.5) * j).normalize();
    const sp = st.speed * (0.8 + Math.random() * 0.4);
    this.p.set([o.x, o.y, o.z], i * 3);
    this.v.set([d.x * sp, d.y * sp, d.z * sp], i * 3);
    this.dur[i] = Math.max(0.12, len / sp) * (0.85 + Math.random() * 0.3);
    this.life[i] = 1;
    this.size[i] = st.size[0] + Math.random() * (st.size[1] - st.size[0]);
    const c = st.col;
    this.col.set([c[0], c[1], c[2], st.alpha], i * 4);
  }

  // keep blowing: emit for one frame from o toward the target point
  emit(kind, o, target, dt) {
    const st = STYLE[kind];
    if (!st || !st.rate) return;
    const dir = target.clone().sub(o); const len = dir.length(); dir.divideScalar(len || 1);
    this.acc += st.rate * dt;
    while (this.acc >= 1) { this.acc -= 1; this.spawn(o, dir, len, st); }
  }

  // one burst (lightning sparks along the bolt)
  burst(kind, o, target, n = 60) {
    const st = STYLE[kind];
    const dir = target.clone().sub(o); const len = dir.length(); dir.divideScalar(len || 1);
    for (let k = 0; k < n; k++) this.spawn(o, dir, len, st);
  }

  update(dt, pxHeight) {
    this.mat.uniforms.uScale.value = pxHeight * 0.9;
    let alive = 0;
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt / this.dur[i];
      if (this.life[i] <= 0) { this.life[i] = 0; continue; }
      alive++;
      const k = i * 3;
      this.p[k] += this.v[k] * dt; this.p[k + 1] += this.v[k + 1] * dt; this.p[k + 2] += this.v[k + 2] * dt;
    }
    this.alive = alive;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aLife.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
  }
}
