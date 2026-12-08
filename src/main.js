import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CloudSim, ISLANDS } from './sim.js';
import { makeNoiseVolume } from './noise.js';
import { Rain, Lightning } from './effects.js';
import { Balloons } from './balloons.js';
import { Troupe } from './creature.js';
import { Sparkles } from './sparkles.js';
import { Bubbles } from './bubbles.js';
import { Puzzles } from './puzzles.js';
import { SoundEngine } from './audio.js';
import { fullscreenVert, cloudFrag, compositeFrag, skyVert, skyFrag, groundVert, groundFrag, oceanFrag } from './shaders.js';
import { createTerrain } from './terrain.js';
import { Tutorial } from './tutorial.js';
import { CloudTitle } from './title.js';
import { Breath } from './breath.js';

const SHOT = new URLSearchParams(location.search).get('shot'); // 'sky', 'sky60' or 'logo': a still for a picture
const SHOT_SIZE = (new URLSearchParams(location.search).get('size') || (SHOT === 'logo' ? '2400x900' : '2560x1600')).split('x').map(Number); // 16:10 by default
if (SHOT) document.documentElement.classList.add('shot');

// ---------- renderer / camera ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance',
  alpha: SHOT === 'logo', preserveDrawingBuffer: !!SHOT });
const dpr = SHOT ? 1 : Math.min(devicePixelRatio, 2);
renderer.setPixelRatio(dpr);
renderer.autoClear = true;

const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 1000);
camera.position.set(-6.5, 9.5, 15.5);
const controls = new OrbitControls(camera, canvas);
controls.target.set(3, 3.2, -2);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 2;
controls.maxDistance = 70;
controls.enablePan = true;
controls.screenSpacePanning = false; // panning slides over the ground, not up into the sky
controls.rotateSpeed = 0.7;

// ---------- simulation ----------
// one grid spans the home cloud and the two islands further out (empty columns are nearly free)
const sim = new CloudSim(180, 40, 154, 0.5, [-19, 0, -64]);
const boxMin = new THREE.Vector3(...sim.min);
const boxMax = boxMin.clone().add(new THREE.Vector3(...sim.size));

const densTex = new THREE.Data3DTexture(sim.bytes, sim.nx, sim.ny, sim.nz);
densTex.format = THREE.RGFormat;
densTex.type = THREE.UnsignedByteType;
densTex.minFilter = densTex.magFilter = THREE.LinearFilter;
densTex.wrapS = densTex.wrapT = densTex.wrapR = THREE.ClampToEdgeWrapping;
densTex.unpackAlignment = 1;
// per-column maps: cloud colour (static) and occupancy (lets the raymarcher stride through empty sky)
const tintTex = new THREE.DataTexture(sim.tintBytes, sim.nx, sim.nz, THREE.RGBAFormat, THREE.UnsignedByteType);
tintTex.minFilter = tintTex.magFilter = THREE.LinearFilter;
tintTex.needsUpdate = true;
const tintHighTex = new THREE.DataTexture(sim.tintHigh, sim.nx, sim.nz, THREE.RGBAFormat, THREE.UnsignedByteType);
tintHighTex.minFilter = tintHighTex.magFilter = THREE.LinearFilter;
tintHighTex.needsUpdate = true;
const occTex = new THREE.DataTexture(sim.occBytes, sim.nx, sim.nz, THREE.RGFormat, THREE.UnsignedByteType);
occTex.minFilter = occTex.magFilter = THREE.NearestFilter;
occTex.unpackAlignment = 1;
occTex.needsUpdate = true;

const NS = 64;
const noiseTex = new THREE.Data3DTexture(makeNoiseVolume(NS), NS, NS, NS);
noiseTex.format = THREE.RGBAFormat;
noiseTex.minFilter = noiseTex.magFilter = THREE.LinearFilter;
noiseTex.wrapS = noiseTex.wrapT = noiseTex.wrapR = THREE.RepeatWrapping;
noiseTex.needsUpdate = true;

// ---------- scene (things that sit behind / inside the clouds) ----------
const scene = new THREE.Scene();
const SUN = new THREE.Vector3(0.55, 0.62, -0.42).normalize();
const PAL = {
  horizon: new THREE.Vector3(0.42, 0.58, 0.95),
  zenith: new THREE.Vector3(0.06, 0.22, 0.8),
  below: new THREE.Vector3(0.22, 0.24, 0.42),
  albedo: new THREE.Vector3(1.0, 0.56, 0.8),
  wet: new THREE.Vector3(0.44, 0.27, 0.46),
  sun: new THREE.Vector3(1.0, 0.8, 0.84).multiplyScalar(5.0),
  ambTop: new THREE.Vector3(0.95, 0.72, 0.95).multiplyScalar(0.5),
  ambBot: new THREE.Vector3(0.48, 0.26, 0.66).multiplyScalar(0.45),
};

const sky = new THREE.Mesh(
  new THREE.SphereGeometry(500, 32, 16),
  new THREE.ShaderMaterial({
    vertexShader: skyVert, fragmentShader: skyFrag, side: THREE.BackSide, depthWrite: false,
    uniforms: {
      uHorizon: { value: PAL.horizon }, uZenith: { value: PAL.zenith }, uBelow: { value: PAL.below },
      uSunDir: { value: SUN }, uStorm: { value: 0 }, uFlash: { value: 0 },
    },
  }),
);
sky.frustumCulled = false;
sky.renderOrder = -10;
scene.add(sky);

const GROUND_Y = -11;
const groundUniforms = {
  uDens: { value: densTex }, uBoxMin: { value: boxMin }, uBoxMax: { value: boxMax },
  uFog: { value: PAL.horizon.clone().lerp(PAL.below, 0.25) },
  uCam: { value: camera.position }, uSunDir: { value: SUN },
  uFlashPos: { value: new THREE.Vector3() }, uFlashI: { value: 0 }, uStorm: { value: 0 }, uTime: { value: 0 },
};
const terrain = createTerrain(scene, GROUND_Y, groundUniforms, groundVert, groundFrag, oceanFrag);
const groundAt = terrain.height;

// lights + haze for the balloons (cloud, sky and ground use their own shaders)
const hemi = new THREE.HemisphereLight(new THREE.Color(1.0, 0.78, 0.9), new THREE.Color(0.45, 0.3, 0.55), 1.1);
const sunLight = new THREE.DirectionalLight(new THREE.Color(1.0, 0.86, 0.88), 2.4);
sunLight.position.copy(SUN).multiplyScalar(50);
scene.add(hemi, sunLight);
const FOG_BASE = new THREE.Color(PAL.horizon.x, PAL.horizon.y, PAL.horizon.z).lerp(new THREE.Color(PAL.below.x, PAL.below.y, PAL.below.z), 0.2);
scene.fog = new THREE.FogExp2(FOG_BASE.clone(), 0.007);
const troupe = new Troupe(sim);
const puzzles = new Puzzles({ sim, troupe, scene });
// effects drawn on top of the finished frame (rainbow sparkles when a friend appears)
const fxScene = new THREE.Scene();
const sparkles = new Sparkles(fxScene);
const breath = new Breath(fxScene); // what Fluffy blows out: wind, cloud, rain, sparks

// You are Fluffy: the keys walk Fluffy about, and every tool comes out of Fluffy's mouth,
// reaching only so far, so you have to go where the work is.
const REACH = 11;
const FOLLOW_DIST = 7.5; // how far behind Fluffy the camera starts
troupe.player = { move: new THREE.Vector3(), hop: false, jumpHeld: false, run: false, still: 0 }; // jumpHeld: hop instead of waddle
troupe.leader.self = true; // Fluffy's own breath doesn't blow Fluffy over
window.__fluffy = { troupe, sim, get camera() { return camera; }, get controls() { return controls; }, get tps() { return tps; }, get balloons() { return balloons; } }; // for poking at it from the console

// The tool tray sits on a little cloud drawn by the renderer, with the same noise, erosion and
// top-down light as the cloud islands, its edge slowly churning. (The tray's own HTML is see-through.)
// Moving or turning the view blows the tray's cloud about: it leans and streams wisps downwind.
const windState = { prevPos: new THREE.Vector3(), prevAz: 0, side: 0, fwd: 0, ready: false };
function updateWind(dt) {
  const u = trayMat.uniforms;
  const az = controls.getAzimuthalAngle();
  if (!windState.ready) { windState.prevPos.copy(camera.position); windState.prevAz = az; windState.ready = true; return; }
  const dp = camera.position.clone().sub(windState.prevPos);
  let dAz = az - windState.prevAz;
  if (dAz > Math.PI) dAz -= Math.PI * 2; else if (dAz < -Math.PI) dAz += Math.PI * 2;
  windState.prevPos.copy(camera.position); windState.prevAz = az;
  const id = 1 / Math.max(dt, 1e-3);
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const fwd = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 2).negate();
  const dist = Math.max(4, camera.position.distanceTo(controls.target));
  // screen-space flow: the world slides opposite to the camera, plus turning swings everything sideways
  const vx = -(dp.dot(right) * id) / dist * 3 + dAz * id * 1.6;
  const vy = -(dp.dot(up) * id) / dist * 3;
  const vf = (dp.dot(fwd) * id) / dist * 3;
  // smoothed wind on the tray: direction and strength on screen, plus a swell for moving forward
  const k = Math.min(1, dt * 3);
  const wx = THREE.MathUtils.clamp(vx * 0.5, -1, 1), wy = THREE.MathUtils.clamp(vy * 0.5, -1, 1);
  u.uWind.value.x += (wx - u.uWind.value.x) * k;
  u.uWind.value.y += (wy - u.uWind.value.y) * k;
  u.uSwell.value += (THREE.MathUtils.clamp(vf * 0.5, -1, 1) - u.uSwell.value) * k;
  u.uWindOff.value.x += u.uWind.value.x * dt * 0.9;
  u.uWindOff.value.y += u.uWind.value.y * dt * 0.9;
}
const trayEl = document.querySelector('.tools');
// a flat cloud drawn behind a piece of UI (the tool tray, the tip bubble), lit like the cloud islands
const cloudPanelMat = () => new THREE.ShaderMaterial({
  uniforms: { uNoise: { value: null }, uTime: { value: 0 }, uTray: { value: new THREE.Vector4() },
    uWind: { value: new THREE.Vector2() }, uWindOff: { value: new THREE.Vector2() }, uSwell: { value: 0 },
    uGrow: { value: 1 }, uSeed: { value: 0 } },
  vertexShader: `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `
    precision highp sampler3D;
    uniform sampler3D uNoise; uniform float uTime; uniform vec4 uTray; // tray left, bottom (buffer px), width, height
    uniform vec2 uWind;     // wind on screen from the view moving (-1..1 each way)
    uniform vec2 uWindOff;  // how far the wind has carried the texture
    uniform float uSwell;   // moving forward billows the cloud up, backing up settles it
    uniform float uGrow;    // 0..1: the cloud puffing into being (or thinning away to nothing)
    uniform float uSeed;    // a different bumpy top for each panel
    float smin(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(b, a, h) - k * h * (1.0 - h); }
    // the cloud's outline in units of the tray height (origin at the tray's bottom-left)
    float sil(vec2 q) {
      float w = uTray.z / uTray.w;
      vec2 a = vec2(0.5, 0.5), b = vec2(w - 0.5, 0.5), pa = q - a, ba = b - a;
      float d = length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - 0.62 - uSwell * 0.08;
      for (int i = 0; i < 9; i++) {
        float fi = float(i);
        float x = 0.6 + fi * (w - 1.2) / 8.0 + sin(fi * 12.9 + uSeed) * 0.12;
        float r = 0.27 + 0.13 * fract(sin(fi * 78.2 + uSeed * 3.1) * 43758.5);
        d = smin(d, length(q - vec2(x, 1.0 + 0.07 * sin(fi * 4.1 + uTime * 0.3))) - r * (1.0 + uSwell * 0.25), 0.2);
        // a lumpy underside too, on panels that float free (the tips)
        if (uSeed > 0.0) d = smin(d, length(q - vec2(x + 0.3 * sin(fi * 7.7 + uSeed), 0.02 + 0.05 * sin(fi * 3.3 + uTime * 0.27))) - r * 0.85, 0.2);
      }
      return d;
    }
    float dens(vec2 q) {
      // the wind leans the top of the cloud over and carries its texture along
      q.x -= uWind.x * 0.28 * (q.y - 0.2);
      q.y -= uWind.y * 0.12 * (q.y - 0.2);
      vec2 flow = -uWindOff;
      vec4 n = texture(uNoise, vec3(q * 0.55 + flow * 0.5, uTime * 0.025));
      float sd = sil(q + (n.rg - 0.5) * (0.22 + length(uWind) * 0.12)) + (n.b - 0.5) * 0.16; // churning edge
      sd += (1.0 - uGrow) * 0.95; // puffing in: the shape swells out from its middle
      float d = smoothstep(0.08, -0.14, sd);
      // wisps streaming off the downwind side
      float ws = length(uWind);
      if (ws > 0.02) {
        vec2 w = uWind / ws;
        for (int k = 1; k <= 5; k++) {
          float f = float(k) / 5.0;
          vec2 qb = q - w * f * 0.9 * ws;  // look back upwind
          float back = smoothstep(0.08, -0.14, sil(qb));
          vec2 sp = vec2(dot(q, w) * 0.35, dot(q, vec2(-w.y, w.x)) * 2.4) + flow * 1.2; // streaks along the wind
          float streak = smoothstep(0.45, 0.8, texture(uNoise, vec3(sp, 0.6 + uTime * 0.02)).r);
          d = max(d, back * streak * (1.0 - f) * ws * 0.9);
        }
      }
      vec4 n2 = texture(uNoise, vec3(q * 1.3 + flow + vec2(uTime * 0.015, 0.0), 0.37 + uTime * 0.008));
      float w = n2.g * 0.58 + n2.b * 0.28 + n2.a * 0.14; // the islands' billowy erosion
      float er = 0.42 + (1.0 - uGrow) * 0.55;               // thinner and wispier while it forms or fades
      return clamp((d - w * er) / (1.0 - w * 0.42 * 0.7), 0.0, 1.0) * smoothstep(0.0, 0.3, uGrow);
    }
    void main() {
      vec2 q = (gl_FragCoord.xy - uTray.xy) / uTray.w;
      float d = dens(q);
      if (d < 0.004) discard;
      // light from above: how much cloud lies between here and the sun
      float ld = 0.0;
      for (int k = 1; k <= 4; k++) ld += dens(q + vec2(-0.05, 0.11) * float(k));
      float lt = exp(-ld * 0.75);
      float powder = 1.0 - exp(-d * 4.0);
      vec3 col = mix(vec3(0.93, 0.74, 0.88), vec3(1.0, 0.99, 0.995), lt * 0.8 + 0.2) * mix(0.9, 1.0, powder);
      col += vec3(1.0, 0.92, 0.97) * pow(1.0 - d, 3.0) * 0.12 * lt; // sunlit fringe
      float a = smoothstep(0.0, 0.55, d);
      gl_FragColor = vec4(col * a, a);
    }`,
  transparent: true, depthTest: false, depthWrite: false,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
});
const trayScene = new THREE.Scene();
function cloudPanel(el, margins, seed = 0) {
  const mat = cloudPanelMat();
  mat.uniforms.uSeed.value = seed;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(18), 3));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  trayScene.add(mesh);
  // fit a quad around the element, with room for the cloud to billow past its edges (NDC)
  const layout = () => {
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const W = innerWidth, H = innerHeight, bw = renderer.domElement.width, bh = renderer.domElement.height;
    const sx = bw / W, sy = bh / H;
    mat.uniforms.uTray.value.set(r.left * sx, (H - r.bottom) * sy, r.width * sx, r.height * sy);
    const [mx, mt, mb] = margins.map((k) => r.height * k);
    const x0 = ((r.left - mx) / W) * 2 - 1, x1 = ((r.right + mx) / W) * 2 - 1;
    const y0 = 1 - ((r.bottom + mb) / H) * 2, y1 = 1 - ((r.top - mt) / H) * 2;
    geo.attributes.position.array.set([x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0]);
    geo.attributes.position.needsUpdate = true;
  };
  return { mat, mesh, layout };
}
const trayPanel = cloudPanel(trayEl, [1.5, 1.2, 0.6]);
const trayMat = trayPanel.mat, layoutTray = trayPanel.layout;

// Tips (puzzle hints and the like) appear front and centre, written inside a little cloud that puffs
// into being, holds while you read, then thins away. One at a time; repeats are skipped.
const tipEl = document.getElementById('tip');
const tipPanel = cloudPanel(tipEl, [0.55, 0.5, 0.35], 2.7);
tipPanel.mesh.visible = false;
const tips = { queue: [], cur: null };
function tip(text, ms = 5000) {
  if (tips.cur?.text === text || tips.queue.some((q) => q.text === text)) return;
  tips.queue.push({ text, ms });
}
window.__tip = tip; // for trying tips from the console
function updateTip(dt) {
  if (!tips.cur && tips.queue.length && !cine.on) { // tips wait while a creator has the stage
    tips.cur = { ...tips.queue.shift(), t: 0 };
    tipEl.textContent = tips.cur.text;
    tipEl.classList.remove('show');
    sound.sparkle();
  }
  const c = tips.cur;
  if (!c) { tipPanel.mesh.visible = false; return; }
  c.t += dt;
  const IN = 0.8, OUT = 1.0, hold = c.ms / 1000 + Math.min(4, c.text.length * 0.025); // longer tips stay longer
  let g = c.t < IN ? c.t / IN : c.t < IN + hold ? 1 : 1 - (c.t - IN - hold) / OUT;
  tipEl.classList.toggle('show', c.t > IN * 0.55 && c.t < IN + hold);
  if (g <= 0) { tips.cur = null; tipPanel.mesh.visible = false; return; }
  g = 1 - Math.pow(1 - g, 2.2); // quick to swell, slow to settle
  tipPanel.mesh.visible = true;
  tipPanel.mat.uniforms.uGrow.value = g;
  tipPanel.mat.uniforms.uNoise.value = noiseTex;
  tipPanel.mat.uniforms.uTime.value = time;
  tipPanel.layout();
}
const bubbles = new Bubbles(fxScene, SUN);
const balloons = new Balloons(scene, 8, 16, boxMin, boxMax, groundAt);

const rain = new Rain(scene);
const lightning = new Lightning(scene);

// ---------- render targets & passes ----------
const sceneRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(1, 1) });
const cloudRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.PlaneGeometry(2, 2);

const cloudMat = new THREE.ShaderMaterial({
  vertexShader: fullscreenVert, fragmentShader: cloudFrag, depthTest: false, depthWrite: false,
  uniforms: {
    uDens: { value: densTex }, uTintMap: { value: tintTex }, uTintHigh: { value: tintHighTex }, uHighSplit: { value: sim.highSplit }, uOcc: { value: occTex }, uNoise: { value: noiseTex }, uDepth: { value: sceneRT.depthTexture },
    uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
    uBoxMin: { value: boxMin }, uBoxMax: { value: boxMax }, uSunDir: { value: SUN },
    uSunCol: { value: PAL.sun.clone() }, uAmbTop: { value: PAL.ambTop.clone() }, uAmbBot: { value: PAL.ambBot.clone() },
    uAlbedo: { value: PAL.albedo }, uWetCol: { value: PAL.wet },
    uTime: { value: 0 }, uStorm: { value: 0 }, uSteps: { value: 120 }, uExt: { value: 7.0 },
    uFlashPos: { value: new THREE.Vector3() }, uFlashI: { value: 0 },
    uFarOffset: { value: new THREE.Vector2() }, uFarSteps: { value: 56 }, uFarOn: { value: SHOT ? 0 : 1 },
    uCrN: { value: 0 }, uCrGroup: { value: new THREE.Vector4() },
    uCocoon: { value: new THREE.Vector4() }, uCocoonR: { value: new THREE.Vector3(1, 1, 1) }, uIce: { value: new THREE.Vector4() },
    uCrBody: { value: Array.from({ length: 12 }, () => new THREE.Matrix4()) },
    ...Object.fromEntries(['uCrArmA', 'uCrArmB', 'uCrLegA', 'uCrLegB', 'uCrFace', 'uCrCol', 'uCrBound']
      .map((k) => [k, { value: Array.from({ length: 12 }, () => new THREE.Vector4()) }])),
  },
});
const cloudScene = new THREE.Scene();
cloudScene.add(new THREE.Mesh(quadGeo, cloudMat));

const compMat = new THREE.ShaderMaterial({
  vertexShader: fullscreenVert, fragmentShader: compositeFrag, depthTest: false, depthWrite: false,
  uniforms: { uScene: { value: sceneRT.texture }, uCloud: { value: cloudRT.texture }, uFlash: { value: 0 }, uExposure: { value: 1.0 },
    uCutout: { value: SHOT === 'logo' && !location.search.includes('nocut') ? 1 : 0 } },
});
const compScene = new THREE.Scene();
compScene.add(new THREE.Mesh(quadGeo, compMat));

let cloudScale = SHOT ? 1 : 0.7;
const MAX_SCALE = 1.0;
const bufSize = new THREE.Vector2();
function resize() {
  const [w, h] = SHOT ? SHOT_SIZE : [innerWidth, innerHeight];
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.getDrawingBufferSize(bufSize);
  sceneRT.setSize(bufSize.x, bufSize.y);
  cloudRT.setSize(Math.max(1, Math.round(bufSize.x * cloudScale)), Math.max(1, Math.round(bufSize.y * cloudScale)));
  lightning.setResolution(bufSize.x, bufSize.y);
}
addEventListener('resize', () => { resize(); trayMat.userData.laid = false; });
resize();

// ---------- tools & UI ----------
const SIZES = {
  blow: [
    { label: 'Straw', r: 0.28, s: 46, rem: 2.6, spread: 0.01 },
    { label: 'Hairdryer', r: 0.75, s: 34, rem: 1.6, spread: 0.03 },
    { label: 'Leaf blower', r: 1.5, s: 28, rem: 1.1, spread: 0.05 },
    { label: 'Jet engine', r: 2.9, s: 26, rem: 0.85, spread: 0.08 },
  ],
  brush: [{ label: 'S', r: 0.8 }, { label: 'M', r: 1.5 }, { label: 'L', r: 2.5 }, { label: 'XL', r: 4 }],
};
const state = { tool: 'blow', size: 1, weather: 'calm', regrow: 0.06 /* how fast clouds heal toward their shape */, growMode: 'billow' };
const sound = new SoundEngine();
const toolBtns = [...document.querySelectorAll('[data-tool]')];
const rainBtn = document.querySelector('[data-tool="rain"]');
const ring = document.getElementById('ring');
const toastEl = document.getElementById('toast');
const soundBtn = document.getElementById('sound');
const menuBtn = document.getElementById('menuBtn');
const menu = document.getElementById('menu');
const TOOL_NAMES = { blow: 'Blow', condense: 'Grow cloud', rain: 'Make it rain', zap: 'Lightning' };
const ICONS = {
  calm: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  rain: '<svg class="i" viewBox="0 0 24 24"><path d="M7 14a4 4 0 0 1-.6-7.95A6 6 0 0 1 18 5a4.5 4.5 0 0 1-.5 9z"/><path d="M8 17l-1 3M12 17l-1 3M16 17l-1 3"/></svg>',
  storm: '<svg class="i" viewBox="0 0 24 24"><path d="M7 13a4 4 0 0 1-.6-7.95A6 6 0 0 1 18 4a4.5 4.5 0 0 1-.5 9z"/><path d="M12 13l-2 4h3l-2 4"/></svg>',
  on: '<svg class="i" viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg>',
  off: '<svg class="i" viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>',
};

const store = {
  get(k, d) { try { const v = localStorage.getItem('pinkcloud.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pinkcloud.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

let toastTimer = 0;
function toast(text, ms = 1400) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}
function toolLabel(t) {
  if (t === 'condense' && state.growMode === 'path') return 'Cloud path';
  return TOOL_NAMES[t];
}
function sizeName() {
  return state.tool === 'blow' ? SIZES.blow[state.size].label : ['Small', 'Medium', 'Large', 'Huge'][state.size];
}
function renderDots() {
  for (const b of toolBtns) {
    const d = b.querySelector('.dots');
    if (d) d.innerHTML = [0, 1, 2, 3].map((k) => `<i class="${k <= state.size ? 'f' : ''}"></i>`).join('');
  }
}
const GROW_SIZE = 1; // Grow cloud has one size: a medium billow, or a medium path
// pick Grow cloud, or if it's already in hand, switch between Billow and Path
function toggleGrow() {
  if (state.tool !== 'condense') { setTool('condense'); return; }
  setGrowMode(state.growMode === 'path' ? 'billow' : 'path');
  toast(state.growMode === 'path' ? 'Grow cloud · Path' : 'Grow cloud · Billow');
}
function setSize(n, announce = true) {
  if (state.tool === 'condense') return; // Grow switches modes instead of sizes
  state.size = Math.max(0, Math.min(3, n));
  renderDots();
  if (announce && state.tool !== 'orbit') toast(state.tool === 'blow' ? sizeName() : `${toolLabel(state.tool)} · ${sizeName()}`);
}
function setTool(t, announce = true) {
  state.tool = t;
  toolBtns.forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  const orbit = false;
  controls.mouseButtons.LEFT = -1;
  canvas.style.cursor = 'none';
  renderDots();
  if (announce) toast(t === 'condense' ? `Grow cloud · ${state.growMode === 'path' ? 'Path' : 'Billow'}` : t === 'blow' ? `Blow · ${sizeName()}` : `${toolLabel(t)} · ${sizeName()}`);
}
function setWeather(w) {
  state.weather = w;
}
function setSound(on) {
  sound.setEnabled(on);
  soundBtn.innerHTML = on ? ICONS.on : ICONS.off;
  soundBtn.setAttribute('aria-pressed', String(on));
  store.set('sound', on);
}

// a soft tick on every control
function feedback(kind) {
  sound.ui(kind);
}

// click a tool to pick it; click the active tool again to step its size
// Grow tool modes: Billow (puffs up) or Path (flat strip). Hovering the Grow button shows the picker.
const growBtn = document.querySelector('[data-tool="condense"]');
const growWrap = growBtn.parentElement;
const flyout = growWrap.querySelector('.flyout');
const growOpts = [...flyout.querySelectorAll('[data-grow]')];
const GROW_ICONS = Object.fromEntries(growOpts.map((o) => [o.dataset.grow, o.querySelector('svg').outerHTML]));
function setGrowMode(m) {
  state.growMode = m;
  store.set('growMode', m);
  growBtn.querySelector('svg').outerHTML = GROW_ICONS[m];
  growBtn.setAttribute('aria-label', m === 'path' ? 'Cloud path' : 'Grow cloud');
  growOpts.forEach((o) => o.classList.toggle('on', o.dataset.grow === m));
}
function openFlyout(open) { flyout.classList.toggle('open', open); }
growOpts.forEach((o) => (o.onclick = (e) => {
  e.stopPropagation();
  const m = o.dataset.grow;
  if (state.tool === 'condense' && state.growMode === m) return; // already on
  setGrowMode(m);
  setTool('condense');
  feedback('tap');
}));
setGrowMode(store.get('growMode', 'billow') === 'path' ? 'path' : 'billow');

toolBtns.forEach((b) => (b.onclick = () => {
  const t = b.dataset.tool;
  if (t === 'condense') { toggleGrow(); feedback('tap'); } // Grow again: Billow <-> Path
  else if (t === state.tool) { setSize((state.size + 1) % 4); feedback('size'); }
  else { setTool(t); feedback('tap'); }
}));
soundBtn.onclick = () => { sound.start(); setSound(!sound.enabled); feedback('toggle'); };
document.getElementById('replayTour').onclick = () => {
  feedback('tap'); menu.hidden = true; menuBtn.setAttribute('aria-expanded', 'false');
  playIntro(true);
};
menuBtn.onclick = () => {
  feedback('menu');
  menu.hidden = !menu.hidden;
  menuBtn.setAttribute('aria-expanded', String(!menu.hidden));
};
document.addEventListener('pointerdown', (e) => {
  sound.start(); // audio may only begin after a user gesture
  if (flyout.classList.contains('open') && !growWrap.contains(e.target)) openFlyout(false);
  if (!menu.hidden && !menu.contains(e.target) && !menuBtn.contains(e.target)) {
    menu.hidden = true;
    menuBtn.setAttribute('aria-expanded', 'false');
  }
}, true);

const musicInput = document.getElementById('musicVol');
const sfxInput = document.getElementById('sfxVol');
musicInput.value = store.get('music', 0.6);
sfxInput.value = store.get('sfx', 0.8);
const applySliders = () => {
  sound.setMusic(Number(musicInput.value));
  sound.setSfx(Number(sfxInput.value));
  store.set('music', Number(musicInput.value)); store.set('sfx', Number(sfxInput.value));
};
[musicInput, sfxInput].forEach((el) => (el.oninput = applySliders));
applySliders();

controls.mouseButtons = { LEFT: -1, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
setTool('blow', false);
setWeather('calm');
setSound(store.get('sound', true));


const moveKeys = new Set();
const MOVE = { w: [0, 1], arrowup: [0, 1], s: [0, -1], arrowdown: [0, -1], a: [-1, 0], arrowleft: [-1, 0], d: [1, 0], arrowright: [1, 0] };
addEventListener('keydown', (e) => { if (!cine.on && !(e.target instanceof HTMLInputElement) && MOVE[e.key.toLowerCase()]) moveKeys.add(e.key.toLowerCase()); });
addEventListener('keyup', (e) => moveKeys.delete(e.key.toLowerCase()));
addEventListener('blur', () => moveKeys.clear());
// walk Fluffy the way the keys point, relative to where the camera looks
const _fwd = new THREE.Vector3();
let shiftHeld = false;
addEventListener('keydown', (e) => { if (e.key === 'Shift') shiftHeld = true; });
addEventListener('keyup', (e) => { if (e.key === 'Shift') shiftHeld = false; if (e.key === ' ') troupe.player.jumpHeld = false; });
addEventListener('blur', () => { troupe.player.jumpHeld = false; });
// Desktop: a third-person camera. Click to capture the mouse; then moving it turns the view around Fluffy
// (and Fluffy turns to look the same way), tools aim at the crosshair, Esc frees the mouse. With the mouse
// free, right-drag still turns the view. The wheel zooms.
const tps = { on: true, yaw: 0, pitch: 0.55, dist: 7.5, near: 7.5, locked: false, resync: true };
if (tps.on) { document.documentElement.classList.add('tps'); controls.minDistance = 0.3; controls.enableRotate = false; controls.enableZoom = false; controls.enablePan = false; controls.enableDamping = false; }
function cloudAt(p) {
  const g = sim.toGrid([p.x, p.y, p.z]), x = Math.round(g[0]), y = Math.round(g[1]), z = Math.round(g[2]);
  if (x < 0 || y < 0 || z < 0 || x >= sim.nx || y >= sim.ny || z >= sim.nz) return 0;
  return sim.dens[x + sim.nx * (y + sim.ny * z)];
}
function tpsTurn(dx, dy) {
  if (cine.on || camFly || introOpen) return;
  tps.yaw -= dx * 0.0028;
  tps.pitch = THREE.MathUtils.clamp(tps.pitch + dy * 0.0022, -1.0, 1.25);
}
document.addEventListener('pointerlockchange', () => {
  tps.locked = document.pointerLockElement === canvas;
  document.documentElement.classList.toggle('locked', tps.locked);
  if (tps.locked) { ptr.over = true; ptr.x = innerWidth / 2; ptr.y = innerHeight / 2; ptr.ndc.set(0, 0); }
  else ptr.down = false;
});
document.addEventListener('mousemove', (e) => { if (tps.locked) tpsTurn(e.movementX, e.movementY); });
canvas.addEventListener('wheel', (e) => {
  if (!tps.on) return;
  e.preventDefault();
  tps.dist = THREE.MathUtils.clamp(tps.dist * Math.exp(e.deltaY * 0.0012), 0.6, 16);
}, { passive: false });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function moveCamera(dt) {
  _fwd.subVectors(controls.target, camera.position).setY(0).normalize();
  let f = 0, r = 0;
  for (const k of moveKeys) { f += MOVE[k][1]; r += MOVE[k][0]; }
  const mv = troupe.player.move.set(_fwd.x * f - _fwd.z * r, 0, _fwd.z * f + _fwd.x * r);
  if (mv.length() > 1) mv.normalize();
  troupe.player.run = shiftHeld;
  // the camera keeps Fluffy in view, gliding after it
  if (!camFly && !introOpen && !cine.on) {
    const L = troupe.leader;
    // up close the camera looks at Fluffy's face; further out, a little over its head
    const lift = tps.on ? 0.22 + 0.68 * THREE.MathUtils.clamp((tps.dist - 0.6) / 5.5, 0, 1) : 0.6; // up close: Fluffy's middle
    const want = new THREE.Vector3(L.pos.x, L.pos.y + lift, L.pos.z);
    const d = want.sub(controls.target).multiplyScalar(1 - Math.exp(-dt * (tps.on ? 6 : 3)));
    controls.target.add(d); camera.position.add(d);
    if (tps.on) {
      if (tps.resync) {
        // pick up from wherever the camera is now (after the intro, a glide or a creator's moment)
        const off = camera.position.clone().sub(controls.target);
        tps.dist = THREE.MathUtils.clamp(off.length(), 0.6, 16);
        tps.yaw = Math.atan2(off.x, off.z);
        tps.pitch = THREE.MathUtils.clamp(Math.asin(off.y / Math.max(1e-3, off.length())), -1.0, 1.25);
        tps.near = tps.dist;
        tps.resync = false;
      }
      const cp = Math.cos(tps.pitch);
      const dir = new THREE.Vector3(Math.sin(tps.yaw) * cp, Math.sin(tps.pitch), Math.cos(tps.yaw) * cp);
      // keep the camera out of the cloud: if cloud lies between Fluffy and where it wants to be, it comes in closer
      let d = tps.dist;
      for (let t = 1.0; t < tps.dist; t += 0.15) { // (Fluffy sits sunk in the fluff: start past its own puff)
        const q = controls.target.clone().addScaledVector(dir, t);
        if (cloudAt(q) > 0.2) { d = Math.max(0.9, t - 0.35); break; }
      }
      tps.near += (d - tps.near) * Math.min(1, dt * (d < tps.near ? 14 : 4)); // snap in fast, ease back out
      camera.position.copy(controls.target).addScaledVector(dir, tps.near);
      // never below the cloud Fluffy stands on: slide up onto its surface and look up past Fluffy instead
      const under = troupe.leader.surface(camera.position.x, camera.position.z, controls.target.y + 0.5);
      const clear = 0.12 + 0.83 * THREE.MathUtils.clamp((tps.near - 0.6) / 4.5, 0, 1); // clear of the visible fluff (less so up close)
      let lifted = false;
      if (under != null && camera.position.y < under + clear) { camera.position.y = under + clear; lifted = true; }
      // look the way the mouse points, through a spot just beyond Fluffy (so Fluffy stays in shot when the camera's lifted)
      (tps.look ??= new THREE.Vector3()).copy(controls.target).addScaledVector(dir, -6);
      if (lifted && tps.pitch > -0.05) tps.look.copy(controls.target); // pushed up by the cloud: keep Fluffy in the middle
      tps.aiming = true;
      troupe.player.lookUp = tps.locked ? -dir.y : null; // Fluffy tips back to look up with you
    }
  } else { tps.resync = true; tps.aiming = false; troupe.player.lookUp = null; }
  // with the mouse captured, Fluffy turns to look where you look
  troupe.player.face = tps.locked ? tps.yaw + Math.PI : null;
}

addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (cine.on) { if (e.key === ' ') e.preventDefault(); return; }
  const tools = ['blow', 'condense', 'rain', 'zap'];
  if (e.key >= '1' && e.key <= '4') {
    const t = tools[+e.key - 1];
    if (t === 'condense') toggleGrow(); // 2 again: Billow <-> Path
    else if (t === state.tool) { setSize((state.size + 1) % 4); feedback('size'); } // again: next size
    else setTool(t);
  }
  if (e.key === '5') tryDance();
  if (e.key === 'e' || e.key === 'E') tryDance();
  if (e.key === ' ') { e.preventDefault(); if (!e.repeat) troupe.player.hop = true; troupe.player.jumpHeld = true; }
  if (e.key === '[') setSize(state.size - 1);
  if (e.key === ']') setSize(state.size + 1);
  if (e.key === 'p' || e.key === 'P') { setGrowMode(state.growMode === 'path' ? 'billow' : 'path'); setTool('condense'); }
  if (e.key === 'm' || e.key === 'M') soundBtn.click();
});

// once everyone's found: dance whenever friends are close (a creator rises the first time on each cloud)
const danceBtn = document.getElementById('danceBtn');
function tryDance() {
  sound.start();
  const ok = troupe.dance();
  if (ok === true) feedback('tap');
  else if (ok === 'room') tip('Not enough room to dance here. Find a flat, open patch of cloud with nothing overhead.', 3000);
  else if (troupe.finale && !troupe.ring) tip('Gather your friends close to dance!', 2500);
}
danceBtn.onclick = (e) => { e.stopPropagation(); tryDance(); };
let danceShown = false;
function updateDanceBtn() {
  const on = !!troupe.finale;
  if (danceBtn.hidden === on) { danceBtn.hidden = !on; trayMat.userData.laid = false; } // the tray's cloud grows to fit it
  if (on && !danceShown) {
    danceShown = true;
    tip('Everyone’s together! Press 5 to dance with your friends — dance on a cloud for the first time and a cloud creator rises.', 4500);
  }
  danceBtn.classList.toggle('ready', on && troupe.canDance());
}

// pointer
const pointers = new Map();
const ptr = { x: 0, y: 0, ndc: new THREE.Vector2(), down: false, over: false };
const raycaster = new THREE.Raycaster();

function setPtr(e) {
  if (tps.on) { ptr.x = innerWidth / 2; ptr.y = innerHeight / 2; ptr.ndc.set(0, 0); return; } // desktop: always aim at the crosshair
  ptr.x = e.clientX; ptr.y = e.clientY;
  ptr.ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
}
canvas.addEventListener('pointerdown', (e) => {
  if (cine.on) return;
  // desktop: the first left click captures the mouse for looking around
  if (tps.on && !tps.locked && e.pointerType === 'mouse' && e.button === 0 && !introOpen && canvas.requestPointerLock) {
    try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch { /* not allowed here: keep the free mouse */ }
    if (!store.get('lookHint', false)) { store.set('lookHint', true); tip('Move the mouse to look around. Esc frees the mouse for the buttons.', 3500); }
    return;
  }
  pointers.set(e.pointerId, e.pointerType);
  setPtr(e);
  if (pointers.size > 1) { ptr.down = false; return; }
  // tap a bubble (with any tool) to pop it and let the critter inside drop back down
  const hitBubble = bubbleUnderPointer();
  if (hitBubble) { hitBubble.pop(); ptr.down = false; ptr.overBubble = false; return; }
  if (state.tool === 'orbit') return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  ptr.down = true;
  if (state.tool === 'zap') zapAtPointer();
  if (state.tool === 'condense' && state.growMode === 'path') startPath();
});
// which critter's bubble (if any) is under the pointer
function bubbleUnderPointer() {
  const ray = pointerRay();
  for (const m of troupe.members) {
    const b = m.bubbleSphere();
    if (b && ray.intersectsSphere(new THREE.Sphere(b.c, b.r * 1.2))) return m;
  }
  return null;
}
canvas.addEventListener('pointermove', (e) => {
  if (tps.on && !tps.locked && e.pointerType === 'mouse' && (e.buttons & 2)) tpsTurn(e.movementX, e.movementY); // right-drag turns
  setPtr(e); ptr.over = true;
  // on desktop, show a hand over a bubble you can pop (re-checked each frame too, as bubbles drift)
  if (e.pointerType === 'mouse') ptr.overBubble = !!bubbleUnderPointer();
});
const up = (e) => { pointers.delete(e.pointerId); ptr.down = false; if (e.pointerType !== 'mouse') ptr.over = false; };
canvas.addEventListener('pointerup', up);
canvas.addEventListener('pointercancel', up);
canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') ptr.over = false; });

function pointerRay() {
  raycaster.setFromCamera(ptr.ndc, camera);
  return raycaster.ray;
}

// Where the pointer "touches" the cloud: first dense voxel, else a point in the layer.
function pointerTarget() {
  const ray = pointerRay();
  const o = ray.origin.toArray(), d = ray.direction.toArray();
  const hit = sim.hitTest(o, d, 0.25);
  if (hit) return { grid: hit.grid, dist: hit.dist, hit: true };
  // fallback: cross the mid-height plane, else a point at target distance
  const midY = boxMin.y + (boxMax.y - boxMin.y) * 0.55;
  let t = Math.abs(d[1]) > 1e-3 ? (midY - o[1]) / d[1] : -1;
  if (!(t > 0 && t < 80)) t = camera.position.distanceTo(controls.target);
  const p = ray.at(t, new THREE.Vector3());
  return { grid: sim.toGrid(p.toArray()), dist: t };
}

// Fluffy's mouth, and where the pointer aims from there (no further than Fluffy's breath reaches)
function mouth() {
  const L = troupe.leader;
  return new THREE.Vector3(L.pos.x + Math.sin(L.yaw) * 0.25 * L.size, L.pos.y + 0.45 * L.size, L.pos.z + Math.cos(L.yaw) * 0.25 * L.size);
}
function aim() {
  let t = pointerTarget();
  if (tps.on) {
    // third person: the crosshair's ray starts at the camera, behind Fluffy, so begin looking for cloud just
    // past Fluffy; otherwise the fluff around Fluffy (or behind it) catches the ray and Fluffy turns round
    const ray = pointerRay(), L = troupe.leader;
    const chest = new THREE.Vector3(L.pos.x, L.pos.y + 0.45 * L.size, L.pos.z);
    const t0 = Math.max(0, chest.clone().sub(ray.origin).dot(ray.direction)) + 0.7;
    const o = ray.at(t0, new THREE.Vector3());
    const hit = sim.hitTest(o.toArray(), ray.direction.toArray(), 0.25);
    t = hit ? { grid: hit.grid, hit: true } : { grid: sim.toGrid(ray.at(t0 + REACH, new THREE.Vector3()).toArray()), hit: false };
  }
  const p = new THREE.Vector3(...sim.toWorld(t.grid)), m = mouth();
  const d = p.distanceTo(m), far = d > REACH;
  if (far) p.sub(m).multiplyScalar(REACH / d).add(m);
  return { p, m, far, hit: t.hit && !far };
}
function reachClamp(p) {
  const L = troupe.leader, dx = p.x - L.pos.x, dz = p.z - L.pos.z, d = Math.hypot(dx, dz);
  if (d > REACH) { p.x = L.pos.x + dx * REACH / d; p.z = L.pos.z + dz * REACH / d; }
  return p;
}
let zapPose = 0;

// ---- path brush: a level strip at the height where the stroke starts ----
const PATH_W = [0.6, 1.0, 1.6, 2.4];
const path = { y: 3.0, last: null };
function startPath() {
  const a = aim();
  if (a.hit) path.y = a.p.y - 0.1;
  path.last = null;
}
function pathPoint() {
  const ray = pointerRay();
  const dy = ray.direction.y;
  if (Math.abs(dy) < 1e-3) return null;
  const t = (path.y - ray.origin.y) / dy;
  if (!(t > 0 && t < 90)) return null;
  return reachClamp(ray.at(t, new THREE.Vector3()));
}
function paintPath(dt) {
  const p = pathPoint();
  if (!p) return;
  const w = PATH_W[GROW_SIZE], thick = 0.85 + 0.3 * w;
  const from = path.last ?? p;
  const n = Math.max(1, Math.ceil(from.distanceTo(p) / (w * 0.35)));
  const q = new THREE.Vector3();
  for (let k = 1; k <= n; k++) {
    q.lerpVectors(from, p, k / n);
    sim.paintSlab(sim.toGrid(q.toArray()), w, thick, dt);
  }
  path.last = p.clone();
}

function zapAtPointer() {
  tour.report('zap');
  const { p, m } = aim();
  const from = m.clone().add(new THREE.Vector3(0, 0.25, 0));
  sim.zap(sim.toGrid(p.toArray()), SIZES.brush[state.size].r * 0.6);
  lightning.strike(from, p, dpr);
  breath.burst('zap', from, p, 50);
  sound.thunder(camera.position.distanceTo(p));
  troupe.startle(p);
  puzzles.onZap(p);
  zapPose = 0.45;
  troupe.leader.breath = { kind: 'zap', at: p };
}

let time = 0;
function applyTool(dt) {
  if (!ptr.down || state.tool === 'zap') return;
  const { p, m } = aim();
  if (state.tool === 'blow') {
    const s = SIZES.blow[state.size];
    const dir = p.clone().sub(m).normalize();
    const o = m.clone().addScaledVector(dir, 0.45);
    sim.blow(o.toArray(), dir.toArray(), s.r, s.s, s.rem, s.spread, dt, REACH + 1.5);
    balloons.blow(o, dir, s.r, s.s, dt);
    troupe.blow(o, dir, s.r, s.s, dt);
  } else if (state.tool === 'condense') {
    if (state.growMode === 'path') paintPath(dt);
    else sim.condense(sim.toGrid(p.toArray()), SIZES.brush[GROW_SIZE].r, dt, time);
  } else if (state.tool === 'rain') {
    sim.soak(sim.toGrid(p.toArray()), SIZES.brush[state.size].r, dt);
  }
}
// Fluffy faces what it's working on, and the breath streams out
function updateBreath(dt) {
  const L = troupe.leader;
  zapPose = Math.max(0, zapPose - dt);
  if (ptr.down && state.tool !== 'zap' && pointers.size <= 1) {
    const { p, m } = aim();
    const kind = state.tool === 'condense' ? (state.growMode === 'path' ? 'path' : 'condense') : state.tool;
    const at = kind === 'path' && path.last ? path.last : p;
    L.breath = { kind, at };
    breath.emit(kind, m, at, dt);
  } else if (zapPose <= 0) L.breath = null;
  breath.update(dt, renderer.domElement.height);
}

function updateRing() {
  if (ptr.over && !ptr.down && matchMedia('(pointer: fine)').matches) ptr.overBubble = !!bubbleUnderPointer();
  const baseCursor = 'none';
  const cur = ptr.overBubble && ptr.over ? 'pointer' : baseCursor;
  if (canvas.style.cursor !== cur) canvas.style.cursor = cur;
  const show = !tps.on && (ptr.over || ptr.down) && !ptr.overBubble; // desktop aims with the crosshair alone
  ring.style.display = show ? 'block' : 'none';
  if (!show) return;
  const isPath = state.tool === 'condense' && state.growMode === 'path';
  const r = state.tool === 'blow' ? SIZES.blow[state.size].r : isPath ? PATH_W[GROW_SIZE] : SIZES.brush[state.tool === 'condense' ? GROW_SIZE : state.size].r;
  const a = aim();
  let at = a.p;
  if (isPath && ptr.down) { const pp = pathPoint(); if (pp) at = pp; }
  const dist = Math.max(1, camera.position.distanceTo(at));
  const px = (r / (dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))) * (innerHeight / 2);
  const size = Math.max(14, Math.min(400, px * 2));
  const sp = at.clone().project(camera);
  const sx = (sp.x * 0.5 + 0.5) * innerWidth, sy = (-sp.y * 0.5 + 0.5) * innerHeight;
  ring.style.width = ring.style.height = size + 'px';
  ring.style.transform = `translate(${sx - size / 2}px, ${sy - size / 2}px)`;
  ring.classList.toggle('far', a.far); // out of Fluffy's reach: it lands at the edge of it
  ring.dataset.tool = isPath ? 'path' : state.tool;
  ring.classList.toggle('active', ptr.down);
}

// ---------- weather ----------
const W = {
  calm: { wetTarget: 0, wetRate: 0.05, storm: 0, rain: 0, wind: 0.5, gust: 0.25, steer: 1.0, turb: 0.1 },
  rain: { wetTarget: 0.62, wetRate: 0.12, storm: 0, rain: 1, wind: 1.6, gust: 1.0, steer: 0.7, turb: 0.5 },
  storm: { wetTarget: 0.95, wetRate: 0.22, storm: 1, rain: 1, wind: 3.8, gust: 3.2, steer: 0.3, turb: 1.6 },
};
const air = { wind: new THREE.Vector3(), windSpeed: 0.5, gust: 0.25, steer: 1, turb: 0.1 };
let stormS = 0, rainS = 0, nextBolt = 2;

function spawnRain(dt) {
  const { nx, nz, colRain, colBase, cell } = sim;
  const ncol = nx * nz;
  const tries = 500;
  const k = 0.9 * dt * (ncol / tries);
  const wind = stormS * 2.5;
  for (let n = 0; n < tries; n++) {
    const c = (Math.random() * ncol) | 0;
    const r = colRain[c];
    if (r <= 0) continue;
    let m = r * k;
    while (m > 0) {
      if (m >= 1 || Math.random() < m) {
        const x = c % nx, z = (c / nx) | 0;
        rain.spawn(boxMin.x + (x + Math.random()) * cell, boxMin.y + (colBase[c] + Math.random() * 0.5) * cell, boxMin.z + (z + Math.random()) * cell, wind);
      }
      m -= 1;
    }
  }
}

function autoLightning(dt) {
  if (stormS < 0.6) return;
  nextBolt -= dt;
  if (nextBolt > 0) return;
  nextBolt = 0.8 + Math.random() * 3.2;
  const { nx, nz, colBase } = sim;
  for (let tries = 0; tries < 40; tries++) {
    const x = (Math.random() * nx) | 0, z = (Math.random() * nz) | 0;
    const cb = colBase[x + nx * z];
    if (cb < 0) continue;
    const p = new THREE.Vector3(...sim.toWorld([x, cb + 1, z]));
    if (Math.random() < 0.35) { lightning.sheet(p.add(new THREE.Vector3(0, 2, 0))); sound.thunder(camera.position.distanceTo(p) + 20, true); return; }
    const end = new THREE.Vector3(p.x + (Math.random() - 0.5) * 8, 0, p.z + (Math.random() - 0.5) * 8);
    end.y = groundAt(end.x, end.z);
    lightning.strike(p, end, dpr);
    sound.thunder(camera.position.distanceTo(p));
    troupe.startle(p);
    puzzles.onZap(p);
    return;
  }
}

// ---------- loop ----------
const SIM_DT = 1 / 30;
// upload only the z-slices of the cloud grid that changed (most of the world is still most of the time)
let densReady = false;
function uploadDensity() {
  const [z0, z1] = sim.dirtyZ;
  if (z1 < z0) return;
  const props = renderer.properties.get(densTex);
  if (!densReady || !props.__webglTexture) { densTex.needsUpdate = true; densReady = true; }
  else {
    const gl = renderer.getContext();
    renderer.state.bindTexture(gl.TEXTURE_3D, props.__webglTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const slab = sim.nx * sim.ny * 2;
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, z0, sim.nx, sim.ny, z1 - z0 + 1, gl.RG, gl.UNSIGNED_BYTE, sim.bytes, z0 * slab);
  }
  sim.dirtyZ = [sim.nz, -1];
}
let beaconT = 0, beaconNext = 0;
let simAcc = 0, last = performance.now(), frameAvg = 16, qualityTimer = 0;
const tmpMat = new THREE.Matrix4();

function frame(now) {
  const dt = Math.max(0, Math.min((now - last) / 1000, 0.05)); // never negative: the first frame's timestamp can predate `last`
  last = now;
  time += dt;

  moveCamera(dt);
  flyCamera(dt);
  updateCine(dt);
  controls.update();
  // never let the camera dip under the land or the sea
  const camFloor = groundAt(camera.position.x, camera.position.z) + 1.2;
  if (camera.position.y < camFloor) { camera.position.y = camFloor; camera.lookAt(controls.target); }
  if (tps.on && tps.aiming && tps.look) camera.lookAt(tps.look); // third person: the view points where the mouse says

  const w = W[state.weather];
  stormS += (w.storm - stormS) * Math.min(1, dt * 0.8);
  rainS += (w.rain - rainS) * Math.min(1, dt * 0.8);

  title.update(dt);
  simAcc += dt;
  let steps = 0;
  while (simAcc >= SIM_DT && steps < 2) {
    applyTool(SIM_DT);
    sim.step(SIM_DT, { wetTarget: w.wetTarget, wetRate: w.wetRate, regrow: state.regrow });
    simAcc -= SIM_DT; steps++;
  }
  if (simAcc > SIM_DT) simAcc = 0;
  if (steps) uploadDensity();
  if (steps) occTex.needsUpdate = true;
  if (sim.tintHighDirty) { tintHighTex.needsUpdate = true; sim.tintHighDirty = false; }

  spawnRain(dt);
  rain.update(dt, GROUND_Y);
  rain.mat.opacity = 0.45 + 0.25 * stormS;
  autoLightning(dt);
  const ea = Math.min(1, dt * 0.5);
  air.windSpeed += (w.wind - air.windSpeed) * ea;
  air.gust += (w.gust - air.gust) * ea;
  air.steer += (w.steer - air.steer) * ea;
  air.turb += (w.turb - air.turb) * ea;
  const wAng = time * 0.015 + 0.6;
  air.wind.set(Math.cos(wAng), 0, Math.sin(wAng)).multiplyScalar(air.windSpeed);
  balloons.update(dt, time, air, camera.position);
  troupe.update(dt, time, { camPos: camera.position, cam: camera, wind: air.wind, balloons: balloons.list });
  troupe.writeUniforms(cloudMat.uniforms);
  // a faint shimmer of motes rising now and then from each cloud whose friend is still waiting there
  beaconT += dt;
  if (!SHOT && beaconT > 0.45) {
    beaconT = 0;
    const k = beaconNext = (beaconNext + 1) % ISLANDS.length;
    if (!troupe.joined.has(k)) sparkles.burst(troupe.islandBeacon(k), 9, 0.6, 3.2, { size: 3.2, color: ISLANDS[k].col });
  }
  if (SHOT) cloudMat.uniforms.uCrN.value = 0;
  tour.update(dt, { pos: camera.position, az: controls.getAzimuthalAngle(), polar: controls.getPolarAngle(),
    dist: camera.position.distanceTo(controls.target), flying: !!camFly });
  puzzles.update(dt, time);
  puzzles.writeUniforms(cloudMat.uniforms);
  rainBtn.classList.toggle('nudge', puzzles.nudgeRain && state.tool !== 'rain');
  const hint = puzzles.hintFor(controls.target);
  if (hint) tip(hint);
  for (const e of puzzles.events) {
    if (e.kind === 'hint') tip(e.text);
    else if (e.kind === 'rainbow') { for (let k = 0; k < 5; k++) setTimeout(() => sound.sparkle(), k * 120); sparkles.burst(e.pos, 80, 0.8, 2.5); }
    else if (e.kind === 'crack') { sound.crack(); sparkles.burst(e.pos, 50, 0.9, 1.4); }
    else if (e.kind === 'shatter') { sound.crack(); setTimeout(() => sound.crack(), 140); sparkles.burst(e.pos, 140, 2.5, 2.5); }
    else if (e.kind === 'sparkle') sparkles.burst(e.pos);
  }
  puzzles.events.length = 0;
  for (const e of troupe.events) {
    const vol = (e.amt ?? 1) / (1 + troupe.pos.distanceToSquared(camera.position) / 120);
    if (e.kind === 'wave') balloons.waveBack(e.balloon);
    else if (e.kind === 'puff') sim.puff(sim.toGrid(e.pos.toArray()), 0.45, 0.9);
    else if (e.kind === 'bubble') {
      sound.bloop();
      if (!store.get('bubbleHint', false)) { store.set('bubbleHint', true); tip('A friend tumbled off! Click the bubble to pop it.', 3500); }
    } else if (e.kind === 'pop') { sound.pop(); sparkles.burst(e.pos, 28, 0.3, 0.9); }
    else if (e.kind === 'sing') sound.setSinging(e.on);
    else if (e.kind === 'hint') tip(e.text);
    else if (e.kind === 'creatorUp') startCine(e.cr, e.center);
    else if (e.kind === 'newCloud') {
      for (let k = 0; k < 8; k++) setTimeout(() => sound.sparkle(), k * 260);
      sparkles.burst(e.pos, 70, 1.0, 3.2);
      setTimeout(() => sparkles.burst(e.pos, 60, 2.2, 3.0), 900);
    } else if (e.kind === 'swell') sim.puff(sim.toGrid(e.pos.toArray()), 0.75, 0.55);
    else if (e.kind === 'sparkle') { const pos = e.pos.clone(); if (e.delay) setTimeout(() => sparkles.burst(pos, 60, 0.35), e.delay * 1000); else sparkles.burst(pos); }
    else if (e.kind === 'joy') { sound.sparkle(); setTimeout(() => sound.sparkle(), 180); setTimeout(() => sound.sparkle(), 360); }
    else if (e.kind === 'hop') sound.hop(vol);
    else sound.poof(vol);
  }
  troupe.events.length = 0;
  let burner = 0;
  for (const b of balloons.list) {
    if (b.burn < 0.05) continue;
    const d2 = b.pos.distanceToSquared(camera.position);
    burner += b.burn / (1 + d2 / 25);
  }
  sound.update({
    wind: air.windSpeed, storm: stormS, rain: rain.count / 5000, flash: lightning.flash, burner,
    blowing: ptr.down && state.tool === 'blow', blowSize: state.size,
    growing: ptr.down && state.tool === 'condense',
  });
  cloudMat.uniforms.uFarOffset.value.x -= air.wind.x * dt * 0.8;
  cloudMat.uniforms.uFarOffset.value.y -= air.wind.z * dt * 0.8;
  const lightDim = 1 - 0.7 * stormS - 0.15 * rainS * (1 - stormS);
  sunLight.intensity = 2.4 * lightDim + lightning.flash * 3;
  hemi.intensity = 1.1 * (1 - 0.5 * stormS) + lightning.flash * 1.5;
  scene.fog.color.copy(FOG_BASE).multiplyScalar(1 - 0.58 * stormS);
  scene.fog.density = 0.007 + 0.012 * stormS + 0.004 * rainS;
  lightning.update(dt);
  updateRing();

  // uniforms
  const cu = cloudMat.uniforms;
  cu.uTime.value = time;
  cu.uStorm.value = stormS;
  const dark = 1 - 0.72 * stormS - 0.18 * rainS * (1 - stormS);
  cu.uSunCol.value.copy(PAL.sun).multiplyScalar(dark);
  cu.uAmbTop.value.copy(PAL.ambTop).multiplyScalar(1 - 0.5 * stormS);
  cu.uAmbBot.value.copy(PAL.ambBot).multiplyScalar(1 - 0.45 * stormS);
  cu.uFlashPos.value.copy(lightning.flashPos);
  cu.uFlashI.value = lightning.flash;
  camera.updateMatrixWorld();
  cu.uCamPos.value.copy(camera.position);
  cu.uCamWorld.value.copy(camera.matrixWorld);
  cu.uInvProj.value.copy(camera.projectionMatrixInverse);
  sky.position.copy(camera.position);
  sky.material.uniforms.uStorm.value = stormS * 0.9 + rainS * 0.15;
  sky.material.uniforms.uFlash.value = lightning.flash;
  const gu = groundUniforms;
  gu.uTime.value = time;
  gu.uFlashPos.value.copy(lightning.flashPos);
  gu.uFlashI.value = lightning.flash;
  gu.uStorm.value = stormS;
  compMat.uniforms.uFlash.value = lightning.flash;

  // passes
  renderer.setRenderTarget(sceneRT);
  renderer.render(scene, camera);
  renderer.setRenderTarget(cloudRT);
  renderer.render(cloudScene, quadCam);
  renderer.setRenderTarget(null);
  renderer.render(compScene, quadCam);
  // the tool tray's cloud under the buttons, blown about as the view moves
  updateWind(dt);
  if (SHOT) { requestAnimationFrame(frame); return; }
  trayMat.uniforms.uNoise.value = noiseTex;
  trayMat.uniforms.uTime.value = time;
  if (!trayMat.userData.laid) { layoutTray(); trayMat.userData.laid = true; }
  trayPanel.mesh.visible = !cine.on; // the tool tray's cloud steps aside during a creator's moment
  updateTip(dt);
  renderer.autoClear = false;
  renderer.render(trayScene, quadCam);
  renderer.autoClear = true;
  updateBreath(dt);
  updateDanceBtn();
  sparkles.update(dt, time, renderer.domElement.height);
  const anyBubble = bubbles.sync(troupe.members.map((m) => m.bubbleSphere()).filter(Boolean), time);
  if (sparkles.points.visible || anyBubble || breath.alive) {
    renderer.autoClear = false;
    renderer.render(fxScene, camera);
    renderer.autoClear = true;
  }

  // adaptive cloud resolution
  frameAvg += ((now - (frame.prev || now)) - frameAvg) * 0.05;
  frame.prev = now;
  qualityTimer += dt;
  if (qualityTimer > 1.2 && !SHOT) {
    qualityTimer = 0;
    let ns = cloudScale;
    if (frameAvg > 24) ns = Math.max(0.3, cloudScale - 0.08);
    else if (frameAvg < 18.5) ns = Math.min(MAX_SCALE, cloudScale + 0.05);
    if (ns !== cloudScale) { cloudScale = ns; resize(); }
  }
  requestAnimationFrame(frame);
}

// ---------- a creator's moment: the camera watches it rise and become a cloud ----------
// Frames the friends dancing round it, then them pointing and waving as the dance ends, follows it up
// until it pops into its new cloud, lingers, and glides back. No input meanwhile; the controls hide.
const cine = { on: false };
window.__cine = cine; // for checking its timing from the console
function startCine(cr, center) {
  if (cine.on || SHOT) return;
  const side = camera.position.clone().sub(center).setY(0);
  if (side.lengthSq() < 0.01) side.set(1, 0, 0);
  side.normalize();
  Object.assign(cine, { on: true, cr, center: center.clone(), side, t: 0, phase: 'dance', phaseT: 0, last: cr.pos.clone(),
    back: { pos: camera.position.clone(), tgt: controls.target.clone() } });
  controls.enabled = false;
  ptr.down = false; moveKeys.clear();
  if (troupe.player) { troupe.player.move.set(0, 0, 0); troupe.player.hop = false; troupe.player.jumpHeld = false; }
  document.documentElement.classList.add('cine');
}
function updateCine(dt) {
  if (!cine.on) return;
  cine.t += dt; cine.phaseT += dt;
  if (troupe.player) troupe.player.move.set(0, 0, 0);
  const cr = cine.cr, alive = troupe.extras.includes(cr) && cr.state !== 'popped';
  if (alive) cine.last.copy(cr.pos);
  const up = new THREE.Vector3(0, 1, 0);
  let pos = null, tgt = null;
  if (cine.phase === 'dance' || cine.phase === 'cheer') {
    // behind the friends (on the far side from where the creator drifts), aiming between them and it,
    // so the group is in the front of the shot looking up and the creator is above them
    const rise = Math.max(0, cine.last.y - cine.center.y);
    const away = new THREE.Vector3(cine.center.x - cine.last.x, 0, cine.center.z - cine.last.z);
    const dir = cine.side.clone().add(away.multiplyScalar(0.6)).setY(0).normalize();
    const group = cine.center.clone().add(new THREE.Vector3(0, 0.5, 0));
    tgt = group.clone().lerp(cine.last, 0.5);
    pos = group.clone().addScaledVector(dir, 6.5 + rise * 0.75 + away.length() * 0.6).addScaledVector(up, 2.4 + rise * 0.3); // high enough to see over the cloud's bumps
    if (cine.phase === 'dance' && !troupe.ring) { cine.phase = 'cheer'; cine.phaseT = 0; }
    if (cine.phase === 'cheer' && cine.phaseT > 3.2) { cine.phase = 'follow'; cine.phaseT = 0; }
  }
  if (cine.phase === 'follow') {
    // alongside the creator as it floats up and turns into a cloud
    tgt = cine.last.clone().add(new THREE.Vector3(0, 0.6, 0));
    pos = tgt.clone().addScaledVector(cine.side, 7.5 + (cr.dissolve || 0) * 6).add(new THREE.Vector3(0, 0.8, 0));
    if (!alive) { cine.phase = 'linger'; cine.phaseT = 0; }
  }
  if (cine.phase === 'linger') {
    tgt = cine.last.clone().add(new THREE.Vector3(0, 0.6, 0));
    pos = tgt.clone().addScaledVector(cine.side, 14).add(new THREE.Vector3(0, 2, 0));
    if (cine.phaseT > 3) {
      cine.phase = 'return'; cine.phaseT = 0;
      // back where you were (in play mode the camera picks Fluffy up again from there)
      const L = troupe.leader, b = cine.back;
      const off = b.pos.clone().sub(b.tgt);
      const tgt2 = troupe.player ? new THREE.Vector3(L.pos.x, L.pos.y + 0.6, L.pos.z) : b.tgt;
      flyTo(tgt2.clone().add(off), tgt2, 2.6);
    }
  }
  if (cine.phase === 'return') {
    if (!camFly) {
      cine.on = false;
      controls.enabled = true;
      document.documentElement.classList.remove('cine');
    }
    return;
  }
  const k = 1 - Math.exp(-dt * (cine.phase === 'follow' ? 2.2 : 1.6));
  camera.position.lerp(pos, k);
  controls.target.lerp(tgt, k);
}

// ---------- intro: the title written in cloud, then a guided tour of the controls ----------
const START_POS = camera.position.clone(), START_TGT = controls.target.clone();
const viewH = new THREE.Vector3().subVectors(START_TGT, START_POS).setY(0).normalize();
const titleRight = new THREE.Vector3(-viewH.z, 0, viewH.x);
const TITLE_C = new THREE.Vector3(START_TGT.x, 14.2, START_TGT.z);
// for the logo still, the word runs straight along the voxel grid (no stair-steps from a diagonal)
const LOGO_C = new THREE.Vector3(26, 14.2, -30);
const title = SHOT === 'logo'
  ? new CloudTitle(sim, { center: LOGO_C, right: new THREE.Vector3(1, 0, 0), width: 34, col: [1, 0.76, 0.9] })
  : new CloudTitle(sim, { center: TITLE_C, right: titleRight, width: 34, col: [1, 0.76, 0.9] });
let camFly = null;
function flyTo(pos, tgt, dur) {
  camFly = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos.clone(), t1: tgt.clone(), t: 0, dur };
  controls.enabled = false;
}
function flyCamera(dt) {
  if (!camFly) return;
  camFly.t += dt / camFly.dur;
  const u = Math.min(1, camFly.t), e = u * u * (3 - 2 * u);
  camera.position.lerpVectors(camFly.p0, camFly.p1, e);
  controls.target.lerpVectors(camFly.t0, camFly.t1, e);
  if (u >= 1) { camFly = null; controls.enabled = true; controls.maxDistance = 70; }
}
// a spot in front of the word, far enough back that it fits the screen
function introPose() {
  const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * (innerWidth / innerHeight);
  const d = Math.max(22, 17 / (tanH * 0.84)); // narrow windows step well back
  const pos = TITLE_C.clone().addScaledVector(viewH, -d); pos.y = TITLE_C.y - 2.5;
  return { pos, tgt: TITLE_C.clone().add(new THREE.Vector3(0, -4.4, 0)) };
}
let introOpen = false;
function endIntro() {
  if (!introOpen) return;
  introOpen = false;
  title.dismiss();
  for (let k = 0; k < 6; k++) setTimeout(() => sound.sparkle(), 300 + k * 160);
  const L = troupe.leader, tgt = new THREE.Vector3(L.pos.x, L.pos.y + 0.6, L.pos.z);
  // from behind and a little above, as the opening view looked
  const h = START_POS.clone().sub(START_TGT).setY(0).normalize(), pitch = 0.6;
  const back = h.multiplyScalar(Math.cos(pitch)).add(new THREE.Vector3(0, Math.sin(pitch), 0)).multiplyScalar(FOLLOW_DIST);
  flyTo(tgt.clone().add(back), tgt, 2.6);
}
function playIntro(withTour) {
  const { pos, tgt } = introPose();
  camera.position.copy(pos); controls.target.copy(tgt);
  camFly = null; controls.enabled = false; controls.maxDistance = 200;
  if (title.state === 'gone' || title.state === 'off') title.show();
  introOpen = true;
  if (withTour) tour.start();
  else {
    // returning players: a moment with the title, then into the sky (or straight away on a tap)
    setTimeout(endIntro, 3600);
    addEventListener('pointerdown', endIntro, { once: true });
  }
}
const tour = new Tutorial({
  store,
  project(v) {
    const p = v.clone().project(camera);
    return { x: (p.x * 0.5 + 0.5) * innerWidth, y: (-p.y * 0.5 + 0.5) * innerHeight, ok: p.z < 1 && Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1 };
  },
  leaderPos: () => troupe.leader.pos.clone().add(new THREE.Vector3(0, 0.55, 0)),
  friendPos: () => {
    const I = troupe.islandInfo(1);
    const y = troupe.leader.surface(I.x, I.z) ?? I.Y + I.H * 0.7;
    return new THREE.Vector3(I.x, y + 0.5, I.z);
  },
  el: (name) => name.startsWith('grow-') ? document.querySelector(`[data-grow="${name.slice(5)}"]`) : document.querySelector(`[data-tool="${name}"]`),
  openFlyout,
  state: () => ({ tool: state.tool, growMode: state.growMode, size: state.size, down: ptr.down }),
  onIntroEnd: endIntro,
  onNice: () => { sound.sparkle(); setTimeout(() => sound.sparkle(), 150); },
  onEnd: endIntro,
});

document.getElementById('loading').remove();
await title.build();
if (SHOT) {
  // empty the sky of game clouds and balloons
  sim.base.fill(0); sim.baseMax.fill(0); if (sim.base0) { sim.base0.fill(0); sim.baseMax0.fill(0); }
  sim.dens.fill(0); sim.colMax.fill(1);
  for (const b of balloons.list) b.group.visible = false;
  const sz = SHOT_SIZE;
  camera.aspect = sz[0] / sz[1]; camera.updateProjectionMatrix();
  controls.enabled = false;
  if (SHOT === 'logo') {
    // straight on to the word, filling the frame
    const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
    const d = 17 / (tanH * 0.86);
    camera.position.copy(LOGO_C).add(new THREE.Vector3(0, 0, d));
    controls.target.copy(LOGO_C);
    title.show();
  } else {
    // level with the horizon: half sky, half land and sea (sky60: 40 sky / 60 ground)
    camera.position.set(4, 16, 46);
    const pitch = SHOT === 'sky60' ? -0.1 * camera.fov * Math.PI / 180 : 0;
    controls.target.set(4, 16 + Math.tan(pitch) * 80, -34);
  }
  controls.update();
  window.dbg = { camera, controls, title, sim };
  window.shotReady = () => title.state === 'hold' || SHOT !== 'logo';
} else playIntro(!store.get('tourDone', false));
requestAnimationFrame(frame);

