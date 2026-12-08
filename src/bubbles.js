// Soap bubbles around critters that fell off a cloud. Drawn in the overlay pass (on top of the finished
// frame) so the volumetric critter inside shows through: mostly clear, with an iridescent rim and a glint.
import * as THREE from 'three';

const vert = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
varying vec3 vW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  vV = normalize(cameraPosition - w.xyz);
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;
const frag = /* glsl */ `
uniform float uTime;
uniform vec3 uSun;
uniform float uPop;     // 0..1 while popping (the film flashes and thins away)
varying vec3 vN;
varying vec3 vV;
varying vec3 vW;
void main() {
  vec3 n = normalize(vN);
  float c = abs(dot(n, vV));
  float rim = pow(1.0 - c, 2.2);
  // thin-film rainbow: hue shifts with viewing angle and swirls slowly over the surface
  float swirl = sin(vW.x * 5.0 + uTime * 0.9) * 0.15 + sin(vW.y * 6.0 - uTime * 0.7) * 0.15;
  vec3 film = 0.55 + 0.45 * cos(6.2832 * (rim * 1.4 + swirl + uTime * 0.05 + vec3(0.0, 0.33, 0.67)));
  float glint = pow(max(dot(reflect(-vV, n), normalize(uSun)), 0.0), 90.0) * 1.6;
  float glint2 = pow(max(dot(reflect(-vV, n), normalize(vec3(-0.5, 0.3, 0.6))), 0.0), 40.0) * 0.5;
  float a = 0.05 + rim * 0.55 + glint + glint2;
  a *= 1.0 - uPop;
  vec3 col = film * (0.35 + rim) + vec3(1.0) * (glint + glint2);
  gl_FragColor = vec4(col * a, a);
}
`;

export class Bubbles {
  constructor(scene, sunDir) {
    this.scene = scene;
    this.geo = new THREE.SphereGeometry(1, 40, 28);
    this.pool = [];
    this.sun = sunDir;
  }

  mesh(i) {
    while (this.pool.length <= i) {
      const m = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
        vertexShader: vert, fragmentShader: frag,
        uniforms: { uTime: { value: 0 }, uSun: { value: this.sun }, uPop: { value: 0 } },
        transparent: true, depthTest: false, depthWrite: false,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      }));
      m.frustumCulled = false;
      this.scene.add(m);
      this.pool.push(m);
    }
    return this.pool[i];
  }

  // spheres: [{ c, r, t }]
  sync(spheres, time) {
    spheres.forEach((s, i) => {
      const m = this.mesh(i);
      m.visible = true;
      m.position.copy(s.c);
      // a soft wobble, like a real bubble
      const w = Math.sin(time * 3.1 + i) * 0.03, w2 = Math.sin(time * 2.3 + i * 2) * 0.03;
      m.scale.set(s.r * (1 + w), s.r * (1 - w + w2), s.r * (1 - w2));
      m.material.uniforms.uTime.value = time + i * 3.7;
    });
    for (let i = spheres.length; i < this.pool.length; i++) this.pool[i].visible = false;
    return spheres.length > 0;
  }
}
