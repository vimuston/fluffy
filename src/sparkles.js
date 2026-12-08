// Rainbow sparkles: a small additive particle system drawn on top of the finished frame.
// burst(pos) throws a swirl of twinkling, rainbow-coloured motes that spiral up and fade.
import * as THREE from 'three';

const MAX = 400;

const vert = /* glsl */ `
attribute float aLife;   // 0..1 remaining
attribute float aSize;
attribute vec3 aColor;
attribute float aSeed;
uniform float uTime;
uniform float uScale;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float tw = 0.55 + 0.45 * sin(uTime * 18.0 + aSeed * 40.0); // twinkle
  float fade = smoothstep(0.0, 0.25, aLife) * smoothstep(1.0, 0.85, aLife);
  vAlpha = fade * tw;
  vColor = aColor;
  gl_PointSize = aSize * uScale * (0.6 + 0.4 * tw) / max(0.1, -mv.z);
}
`;
const frag = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = length(q);
  // soft glow plus a little four-point star
  float glow = exp(-r * r * 5.0);
  float star = max(0.0, 1.0 - abs(q.x) * 9.0) * max(0.0, 1.0 - abs(q.y) * 1.6)
             + max(0.0, 1.0 - abs(q.y) * 9.0) * max(0.0, 1.0 - abs(q.x) * 1.6);
  float a = (glow + star * 0.8) * vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.35 * star) * a, a);
}
`;

export class Sparkles {
  constructor(scene) {
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(MAX * 3);
    this.life = new Float32Array(MAX);
    this.size = new Float32Array(MAX);
    this.col = new Float32Array(MAX * 3);
    this.seed = new Float32Array(MAX);
    this.vel = new Float32Array(MAX * 3);
    this.center = new Float32Array(MAX * 3);
    this.dur = new Float32Array(MAX);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3));
    this.geo.setAttribute('aSeed', new THREE.BufferAttribute(this.seed, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vert, fragmentShader: frag,
      uniforms: { uTime: { value: 0 }, uScale: { value: 300 } },
      transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
    this.next = 0;
  }

  // a swirl of rainbow motes around pos (radius ~r), rising over ~dur seconds
  // opts: size (multiplier), color ([r,g,b]: motes in shades of it instead of rainbow)
  burst(pos, n = 90, r = 0.45, dur = 2.2, opts = {}) {
    const c = new THREE.Color();
    for (let k = 0; k < n; k++) {
      const i = this.next;
      this.next = (this.next + 1) % MAX;
      const a = Math.random() * Math.PI * 2, rr = r * (0.3 + Math.random() * 0.9);
      this.center.set([pos.x, pos.y, pos.z], i * 3);
      this.pos.set([pos.x + Math.cos(a) * rr, pos.y + Math.random() * 0.3, pos.z + Math.sin(a) * rr], i * 3);
      // swirl: tangential + upward drift
      const up = 0.2 + Math.random() * 0.45;
      const sp = 0.35 + Math.random() * 0.45;
      this.vel.set([-Math.sin(a) * sp, up, Math.cos(a) * sp], i * 3);
      if (opts.color) c.setRGB(...opts.color).offsetHSL((Math.random() - 0.5) * 0.06, 0.1, 0.05 + Math.random() * 0.1);
      else c.setHSL(Math.random(), 0.9, 0.68);
      this.col.set([c.r * 1.4, c.g * 1.4, c.b * 1.4], i * 3);
      this.size[i] = (0.06 + Math.random() * 0.09) * (opts.size ?? 1);
      this.seed[i] = Math.random();
      this.dur[i] = dur * (0.6 + Math.random() * 0.6);
      this.life[i] = 1;
    }
  }

  update(dt, time, viewportHeight) {
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uScale.value = viewportHeight * 0.9;
    let any = false;
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      any = true;
      this.life[i] = Math.max(0, this.life[i] - dt / this.dur[i]);
      const o = i * 3;
      // spiral around the burst centre while rising
      const dx = this.pos[o] - this.center[o], dz = this.pos[o + 2] - this.center[o + 2];
      this.vel[o] += -dx * 4.5 * dt; this.vel[o + 2] += -dz * 4.5 * dt;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt;
    }
    this.points.visible = any;
    if (any) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.aLife.needsUpdate = true;
      this.geo.attributes.aSize.needsUpdate = true;
      this.geo.attributes.aColor.needsUpdate = true;
      this.geo.attributes.aSeed.needsUpdate = true;
    }
  }
}
