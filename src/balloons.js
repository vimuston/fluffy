// Hot air balloons drifting around the cloud. They ride the wind, steer gently by
// changing altitude/heading, and now and then sail right through the cloud.
import * as THREE from 'three';

const PAIRS = [
  ['#fff1e0', '#ff6f7d'],
  ['#ffffff', '#9b7bff'],
  ['#4fd1c5', '#ff9ccf'],
  ['#ffd35c', '#ff8a3d'],
  ['#c8f7d8', '#ffffff'],
  ['#e8364f', '#fff6ee'],
  ['#7ec8ff', '#ffe07a'],
  ['#ff5fa2', '#3a2f7a'],
];

const PROFILE = [
  [0.0, 0.0], [0.13, 0.02], [0.3, 0.22], [0.52, 0.5], [0.7, 0.85], [0.78, 1.15],
  [0.75, 1.42], [0.62, 1.68], [0.42, 1.86], [0.2, 1.96], [0.0, 2.0],
];

// Smooth envelope: an indexed lathe (smooth normals, UVs) wearing a soft-edged stripe texture.
// The stripes, bands and seams live in a mipmapped texture, so their edges stay soft at any distance.
const ENV_TEX = new Map();
// a colour nudged a little (hue / saturation / lightness), for variety from balloon to balloon and panel to panel
function nudge(c, h, s, l) { return new THREE.Color(c).offsetHSL(h, s, l).getStyle(); }
function envelopeTexture(c1, c2, stripes, prof, seed = 0) {
  const key = c1 + c2 + stripes + ':' + seed;
  if (ENV_TEX.has(key)) return ENV_TEX.get(key);
  const rnd = (k) => { const x = Math.sin(seed * 91.7 + k * 12.9898) * 43758.5453; return x - Math.floor(x); };
  const c3 = new THREE.Color(c1).lerp(new THREE.Color(c2), 0.5).offsetHSL(0.04, 0.05, 0.04).getStyle(); // a third tone on some
  const W = 512, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  // stripes around (u), with a soft gradient across each so it reads as rounded fabric panels
  const n = stripes * 2, sw = W / n;
  const tri = seed % 3 === 0;
  for (let k = 0; k < n; k++) {
    const grd = g.createLinearGradient(k * sw, 0, (k + 1) * sw, 0);
    let c = tri ? [c1, c2, c3][k % 3] : k % 2 ? c1 : c2;
    c = nudge(c, (rnd(k) - 0.5) * 0.02, 0, (rnd(k + 50) - 0.5) * 0.06); // no two panels quite alike
    // each panel bellies out a little: deeper at its seams, brighter down its middle
    grd.addColorStop(0, nudge(c, 0, 0.04, -0.12)); grd.addColorStop(0.22, nudge(c, 0, 0, -0.03));
    grd.addColorStop(0.5, nudge(c, 0, -0.02, 0.05));
    grd.addColorStop(0.78, nudge(c, 0, 0, -0.03)); grd.addColorStop(1, nudge(c, 0, 0.04, -0.12));
    g.fillStyle = grd;
    g.fillRect(k * sw - 0.5, 0, sw + 1, H);
  }
  // faint fabric weave and a little sun-fading near the top
  for (let k = 0; k < 2600; k++) {
    g.fillStyle = `rgba(${rnd(k + 900) < 0.5 ? '255,255,255' : '40,20,40'},${0.03 + rnd(k + 1400) * 0.04})`;
    g.fillRect(rnd(k + 2000) * W, rnd(k + 3000) * H, 1 + rnd(k) * 2, 1);
  }
  const fade = g.createLinearGradient(0, 0, 0, H * 0.35);
  fade.addColorStop(0, 'rgba(255,255,255,0.12)'); fade.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = fade; g.fillRect(0, 0, W, H * 0.35);
  // v runs along the profile points; find the rows for the decorative bands by height
  const yAt = (v) => { const f = v * (prof.length - 1), i = Math.min(prof.length - 2, Math.floor(f)); return prof[i].y + (prof[i + 1].y - prof[i].y) * (f - i); };
  const band = new THREE.Color(c2).lerp(new THREE.Color('#ffffff'), 0.15).getStyle();
  const trim = nudge(c1, 0.02, 0.1, -0.18);
  for (let row = 0; row < H; row++) {
    const y = yAt(1 - row / (H - 1)); // canvas row 0 is the top of the texture (v = 1)
    if ((y > 1.55 && y < 1.72) || y < 0.12) { g.fillStyle = band; g.fillRect(0, row, W, 1); }
    // thin trim lines along the band edges
    if (Math.abs(y - 1.55) < 0.012 || Math.abs(y - 1.72) < 0.012 || Math.abs(y - 0.12) < 0.012) { g.fillStyle = trim; g.fillRect(0, row, W, 1); }
  }
  // soft seams between panels and along the band edges
  g.strokeStyle = 'rgba(40, 20, 40, 0.22)';
  g.lineWidth = 2;
  for (let k = 0; k <= n; k++) { g.beginPath(); g.moveTo(k * sw, 0); g.lineTo(k * sw, H); g.stroke(); }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  ENV_TEX.set(key, tex);
  return tex;
}

function envelopeGeometry(c1, c2, stripes, seed = 0) {
  let prof = PROFILE.map(([x, y]) => new THREE.Vector2(x, y));
  prof = new THREE.SplineCurve(prof).getPoints(48);
  prof[0].set(0, 0);
  prof[prof.length - 1].set(0, 2);
  const geo = new THREE.LatheGeometry(prof, 96);
  const seg = (Math.PI * 2) / (stripes * 2);
  return { geo, prof, seg, map: envelopeTexture(c1, c2, stripes, prof, seed) };
}

// ---- shared bits for the detailed balloons ----
let SH = null;
function shared() {
  if (SH) return SH;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d');
  cv.width = cv.height = 256;
  g.fillStyle = '#3e2412';
  g.fillRect(0, 0, 256, 256);
  // woven rows of cane around vertical stakes, each strand its own shade of honey, tan or toffee
  const canes = ['#c8935a', '#dcaa6c', '#b67d45', '#e6bb7f', '#a8703c', '#d29d5e'];
  let sd = 7;
  const r = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
  for (let row = 0; row < 32; row++) {
    for (let col = 0; col < 17; col++) {
      const x = col * 16 + (row % 2 ? 8 : 0), y = row * 8 + 4;
      const base = new THREE.Color(canes[Math.floor(r() * canes.length)]).offsetHSL(0, 0, (r() - 0.5) * 0.08);
      const grd = g.createLinearGradient(0, y - 4, 0, y + 4);
      grd.addColorStop(0, base.clone().offsetHSL(0, 0.05, -0.22).getStyle());
      grd.addColorStop(0.45, base.clone().offsetHSL(0, -0.05, 0.1).getStyle()); // a sheen along each strand
      grd.addColorStop(1, base.clone().offsetHSL(0, 0.05, -0.25).getStyle());
      g.fillStyle = grd;
      g.beginPath();
      g.ellipse(x, y, 8.2, 3.4, (r() - 0.5) * 0.08, 0, Math.PI * 2);
      g.fill();
      if (r() < 0.25) { g.fillStyle = 'rgba(255,240,210,0.25)'; g.fillRect(x - 4, y - 1.5, 6, 1); } // glints
    }
  }
  // weathered: darker and dustier toward the bottom, where it's scuffed on landings
  const wear = g.createLinearGradient(0, 0, 0, 256);
  wear.addColorStop(0, 'rgba(0,0,0,0)'); wear.addColorStop(0.7, 'rgba(30,15,5,0.08)'); wear.addColorStop(1, 'rgba(30,15,5,0.32)');
  g.fillStyle = wear; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(60,30,10,0.55)';
  g.lineWidth = 1.5;
  for (let x = 0; x <= 256; x += 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 256); g.stroke(); }
  const wicker = new THREE.CanvasTexture(cv);
  wicker.colorSpace = THREE.SRGBColorSpace;
  wicker.wrapS = wicker.wrapT = THREE.RepeatWrapping;
  wicker.repeat.set(1.2, 0.85);
  wicker.anisotropy = 4;
  SH = {
    wicker: new THREE.MeshLambertMaterial({ map: wicker, side: THREE.DoubleSide }),
    floor: new THREE.MeshLambertMaterial({ color: '#5a3820', side: THREE.DoubleSide }),
    leather: new THREE.MeshLambertMaterial({ color: '#7a4b2b' }), // warm tan leather rim and posts
    steel: new THREE.MeshLambertMaterial({ color: '#b8b8c4' }),
    dark: new THREE.MeshLambertMaterial({ color: '#2a2230' }),
    sand: new THREE.MeshLambertMaterial({ color: '#c9b089' }),
    skin: ['#f1c7a4', '#a8714f', '#d9a07c'].map((c) => new THREE.MeshLambertMaterial({ color: c })),
    coats: ['#3d6bd8', '#e2b23a', '#3aa676', '#d6457a', '#6b4fc7'].map((c) => new THREE.MeshLambertMaterial({ color: c })),
    cable: new THREE.LineBasicMaterial({ color: '#2a1e26' }),
  };
  return SH;
}

let PEOPLE = null;
function people() {
  if (PEOPLE) return PEOPLE;
  const mat = (c) => new THREE.MeshLambertMaterial({ color: c });
  PEOPLE = {
    torso: new THREE.CapsuleGeometry(0.026, 0.06, 8, 20),
    shoulders: new THREE.SphereGeometry(0.03, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.5).scale(1.15, 0.55, 0.95),
    zip: new THREE.BoxGeometry(0.003, 0.05, 0.002),
    button: new THREE.SphereGeometry(0.0032, 8, 6),
    collar: new THREE.TorusGeometry(0.019, 0.006, 8, 20, Math.PI * 1.4).rotateX(Math.PI / 2).rotateY(Math.PI * 0.8),
    scarf: new THREE.TorusGeometry(0.021, 0.008, 10, 24).rotateX(Math.PI / 2),
    scarfTail: new THREE.BoxGeometry(0.012, 0.03, 0.004).translate(0, -0.015, 0),
    neck: new THREE.CylinderGeometry(0.01, 0.011, 0.014, 12),
    head: new THREE.SphereGeometry(0.026, 24, 18),
    ear: new THREE.SphereGeometry(0.0065, 10, 8).scale(0.6, 1, 0.8),
    eyeWhite: new THREE.SphereGeometry(0.0046, 10, 8).scale(1, 1.15, 0.6),
    eye: new THREE.SphereGeometry(0.0029, 8, 6),
    glint: new THREE.SphereGeometry(0.0009, 6, 4),
    brow: new THREE.CapsuleGeometry(0.0011, 0.006, 2, 6).rotateZ(Math.PI / 2),
    mouth: new THREE.TorusGeometry(0.0055, 0.0012, 6, 12, Math.PI).rotateZ(Math.PI),
    blush: new THREE.CircleGeometry(0.0042, 12),
    nose: new THREE.SphereGeometry(0.0048, 10, 8),
    hairCap: new THREE.SphereGeometry(0.0285, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
    fringe: new THREE.SphereGeometry(0.0285, 16, 6, -0.9, 1.8, Math.PI * 0.28, Math.PI * 0.14),
    bun: new THREE.SphereGeometry(0.011, 12, 10),
    tail: new THREE.CapsuleGeometry(0.006, 0.026, 4, 8),
    capCrown: new THREE.CylinderGeometry(0.022, 0.027, 0.016, 20),
    visor: new THREE.CylinderGeometry(0.02, 0.02, 0.003, 16, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 1.15),
    bobble: new THREE.SphereGeometry(0.009, 12, 10),
    rib: new THREE.TorusGeometry(0.0272, 0.0035, 6, 22).rotateX(Math.PI / 2),
    brim: new THREE.CylinderGeometry(0.05, 0.05, 0.004, 28),
    band: new THREE.CylinderGeometry(0.0232, 0.0232, 0.005, 20, 1, true),
    goggles: new THREE.TorusGeometry(0.006, 0.0018, 6, 14),
    camera: new THREE.BoxGeometry(0.022, 0.015, 0.012),
    lens: new THREE.CylinderGeometry(0.004, 0.004, 0.006, 10).rotateX(Math.PI / 2),
    sleeve: new THREE.CylinderGeometry(0.0085, 0.0098, 0.062, 12).translate(0, -0.031, 0),
    cuff: new THREE.TorusGeometry(0.0088, 0.0022, 6, 14).rotateX(Math.PI / 2).translate(0, -0.062, 0),
    hand: new THREE.SphereGeometry(0.0105, 12, 10).scale(0.9, 1.1, 0.8).translate(0, -0.073, 0),
    thumb: new THREE.CapsuleGeometry(0.0032, 0.005, 3, 6).rotateZ(0.6).translate(0.007, -0.07, 0.004),
    hair: ['#3b2a20', '#c99a5b', '#1e1a1a', '#8a4b2a', '#d8d2c4'].map(mat),
    knit: ['#e8505b', '#f2c14e', '#4fb3d9', '#f4f1ea', '#7c5cd6', '#3aa676'].map(mat),
    white: mat('#fbf8f4'), pupil: mat('#2b2230'), shine: new THREE.MeshBasicMaterial({ color: '#ffffff' }),
    lips: mat('#b5545c'), blushM: new THREE.MeshBasicMaterial({ color: '#ff8a9a', transparent: true, opacity: 0.45, depthWrite: false }),
    brass: mat('#c8a24a'), glass: mat('#6fa8c8'), mitt: ['#7a4a2a', '#2f2f3a', '#c23b4a', '#e8dcc8'].map(mat),
  };
  return PEOPLE;
}

function lines(points, mat) {
  return new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3)), mat);
}

const CORNERS = [[1, 1], [1, -1], [-1, -1], [-1, 1]];

function detailedBasket(tilt, i, c2) {
  const S = shared();
  const w = 0.3, h = 0.22, hw = w / 2;
  const basket = new THREE.Group();
  const side = new THREE.PlaneGeometry(w, h);
  const rimGeo = new THREE.BoxGeometry(w + 0.03, 0.028, 0.028);
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    const m = new THREE.Mesh(side, S.wicker);
    m.position.set(Math.sin(a) * hw, 0, Math.cos(a) * hw);
    m.rotation.y = a;
    const r = new THREE.Mesh(rimGeo, S.leather); // padded leather rim
    r.position.set(Math.sin(a) * hw, h / 2, Math.cos(a) * hw);
    r.rotation.y = a;
    basket.add(m, r);
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, w).rotateX(-Math.PI / 2), S.floor);
  floor.position.y = -h / 2;
  basket.add(floor);
  const postGeo = new THREE.BoxGeometry(0.022, h, 0.022);
  for (const [x, z] of CORNERS) {
    const p = new THREE.Mesh(postGeo, S.leather);
    p.position.set(x * hw, 0, z * hw);
    basket.add(p);
  }
  // sandbags hanging off two sides
  const bagGeo = new THREE.SphereGeometry(1, 8, 6);
  for (let k = 0; k < 4; k++) {
    const bag = new THREE.Mesh(bagGeo, S.sand);
    bag.scale.set(0.028, 0.04, 0.028);
    bag.position.set((k < 2 ? 1 : -1) * (hw + 0.03), h / 2 - 0.07, k % 2 ? 0.07 : -0.07);
    basket.add(bag);
  }
  // passengers: little people facing outward, with scarves, hair or hats, two arms (one waves back)
  const nP = 1 + (i % 3);
  const spots = [[-0.06, 0.05], [0.06, -0.05], [0.06, 0.06]];
  const G = people();
  const waveArms = [];
  for (let k = 0; k < nP; k++) {
    const [x, z] = spots[k];
    const seed = i * 7 + k * 3;
    const pg = new THREE.Group();
    pg.position.set(x, h / 2, z);
    pg.rotation.y = Math.atan2(x, z) + (k ? 0.3 : -0.2);
    const coat = S.coats[(i + k * 2) % S.coats.length], skin = S.skin[(i + k) % S.skin.length];
    const hair = G.hair[seed % G.hair.length], knit = G.knit[(seed + 2) % G.knit.length];
    const add = (geo, m, x, y, z, rx = 0, ry = 0, rz = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.rotation.set(rx, ry, rz); pg.add(o); return o; };
    // body: a padded jacket with shoulders, a collar and a zip (or buttons), a scarf with a trailing end
    add(G.torso, coat, 0, -0.008, 0);
    add(G.shoulders, coat, 0, 0.026, 0);
    if (seed % 2) add(G.zip, S.steel, 0, 0.0, 0.0262);
    else for (const by of [0.012, -0.004, -0.02]) add(G.button, S.dark, 0, by, 0.0262);
    add(G.scarf, knit, 0, 0.038, 0);
    add(G.scarfTail, knit, 0.009, 0.034, 0.02, 0.25, 0, -0.2);
    add(G.neck, skin, 0, 0.046, 0);
    // head with a proper little face
    add(G.head, skin, 0, 0.071, 0);
    for (const ex of [-1, 1]) {
      add(G.ear, skin, ex * 0.0255, 0.071, -0.002);
      add(G.eyeWhite, G.white, ex * 0.0093, 0.0755, 0.0222);
      add(G.eye, G.pupil, ex * 0.0093, 0.0753, 0.0247);
      add(G.glint, G.shine, ex * 0.0093 + 0.0012, 0.0768, 0.0272);
      add(G.brow, hair, ex * 0.0095, 0.0842, 0.0226, 0, 0, ex * (seed % 3 === 0 ? 0.25 : -0.12));
      const b = add(G.blush, G.blushM, ex * 0.0148, 0.0665, 0.0212); b.lookAt(pg.localToWorld(new THREE.Vector3(ex * 0.05, 0.0665, 0.2)));
    }
    add(G.nose, skin, 0, 0.0695, 0.0262);
    add(G.mouth, G.lips, 0, 0.0628, 0.0248);
    const style = seed % 4;
    if (style !== 2) { // hair (under caps and sun hats too), with a fringe, and a bun or ponytail on some
      add(G.hairCap, hair, 0, 0.073, -0.002, -0.25);
      add(G.fringe, hair, 0, 0.0735, 0.0012, -0.25);
      if (seed % 3 === 1) add(G.bun, hair, 0, 0.094, -0.016);
      else if (seed % 3 === 2) add(G.tail, hair, 0, 0.062, -0.03, 0.5);
    }
    if (style === 1) { // pilot's cap with a visor, goggles pushed up on top
      const cap = add(G.hairCap, knit, 0, 0.076, 0); // a snug dome over the hair
      cap.scale.set(1.08, 1.0, 1.08);
      add(G.visor, knit, 0, 0.086, 0.019);
      for (const gx of [-0.0085, 0.0085]) add(G.goggles, G.brass, gx, 0.1, 0.017, -0.5);
    } else if (style === 2) { // bobble beanie with a ribbed band
      const bean = add(G.hairCap, knit, 0, 0.081, 0); // sits above the eyebrows
      bean.scale.set(1.06, 1.05, 1.06);
      add(G.rib, knit, 0, 0.083, 0);
      add(G.bobble, S.sand, 0, 0.108, 0);
    } else if (style === 3) { // sun hat with a band
      add(G.brim, S.sand, 0, 0.09, 0);
      add(G.capCrown, S.sand, 0, 0.098, 0);
      add(G.band, knit, 0, 0.093, 0);
    }
    if (seed % 5 === 1) { // a camera on a strap
      add(G.camera, S.dark, 0, 0.012, 0.028);
      add(G.lens, S.steel, 0, 0.012, 0.036);
    }
    // arms: one waves when the cloud critters wave, the other rests on the basket rim
    const side = k % 2 ? -1 : 1;
    for (const sd of [side, -side]) {
      const arm = new THREE.Group();
      arm.position.set(sd * 0.033, 0.03, 0);
      const mitt = (seed + k) % 3 === 0 ? G.mitt[seed % G.mitt.length] : skin; // gloves on some
      arm.add(new THREE.Mesh(G.sleeve, coat), new THREE.Mesh(G.cuff, knit), new THREE.Mesh(G.hand, mitt), new THREE.Mesh(G.thumb, mitt));
      pg.add(arm);
      if (sd === side) {
        arm.rotation.z = sd * 0.12;
        arm.userData = { side: sd, ph: Math.random() * 6 };
        waveArms.push(arm);
      } else {
        arm.rotation.set(-0.9, 0, sd * 0.15); // resting forward on the rim
      }
    }
    basket.add(pg);
  }
  tilt.add(basket);

  // burner frame: four poles from the corners up to the burner
  const top = 0.38, fr = 0.07;
  const pts = [];
  for (const [x, z] of CORNERS) pts.push(x * hw, h / 2, z * hw, x * fr, top, z * fr);
  for (let k = 0; k < 4; k++) {
    const [x, z] = CORNERS[k], [x2, z2] = CORNERS[(k + 1) % 4];
    pts.push(x * fr, top, z * fr, x2 * fr, top, z2 * fr);
  }
  tilt.add(lines(pts, S.cable));
  const burner = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.05, 14), S.steel);
  burner.position.y = top + 0.015;
  const coil = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.009, 6, 16).rotateX(Math.PI / 2), S.steel);
  coil.position.y = top + 0.045;
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.12, 10), S.steel);
  tank.position.set(-0.09, -0.02, -0.09);
  tilt.add(burner, coil, tank);

  // flying cables: frame corners up to the skirt's load ring
  const cab = [];
  const ringY = 0.42, ringR = 0.17;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const [cx, cz] = CORNERS[k >> 1];
    cab.push(cx * fr, top, cz * fr, Math.cos(a) * ringR, ringY, Math.sin(a) * ringR);
  }
  tilt.add(lines(cab, S.cable));
  // skirt (scoop) under the envelope mouth
  const skirt = new THREE.Mesh(
    new THREE.CylinderGeometry(0.13, 0.17, 0.16, 24, 1, true),
    new THREE.MeshLambertMaterial({ color: c2, side: THREE.DoubleSide }),
  );
  skirt.position.y = 0.5;
  tilt.add(skirt);
  return waveArms;
}

function simpleBasket(tilt) {
  const basket = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, 0.26), shared().wicker);
  tilt.add(basket);
  const rp = [];
  for (const [x, z] of CORNERS) rp.push(x * 0.12, 0.1, z * 0.12, x * 0.09, 0.58, z * 0.09);
  tilt.add(lines(rp, new THREE.LineBasicMaterial({ color: '#4a3040' })));
}

function makeBalloon(i, detailed) {
  // the base pair, shifted a touch per balloon so repeats of a pair still differ
  const [b1, b2] = PAIRS[i % PAIRS.length], jr = (k) => { const x = Math.sin(i * 37.1 + k * 9.7) * 4375.85; return x - Math.floor(x) - 0.5; };
  const c1 = nudge(b1, jr(1) * 0.05, jr(2) * 0.12, jr(3) * 0.08), c2 = nudge(b2, jr(4) * 0.05, jr(5) * 0.12, jr(6) * 0.08);
  const g = new THREE.Group();
  const tilt = new THREE.Group(); // sways around the basket
  g.add(tilt);
  const stripes = 6 + (i % 3) * 2;
  // every balloon gets the full envelope; far-flock balloons swap baskets by distance (see update)
  const { geo, map } = envelopeGeometry(c1, c2, stripes, i);
  const envMat = new THREE.MeshLambertMaterial({ map });
  const env = new THREE.Mesh(geo, envMat);
  env.position.y = 0.55;
  tilt.add(env);
  {
    // crown ring at the top of the envelope
    const crown = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.012, 6, 20).rotateX(Math.PI / 2), shared().leather);
    crown.position.y = 2.54;
    tilt.add(crown);
  }
  const hi = new THREE.Group();
  const waveArms = detailedBasket(hi, i, c2);
  tilt.add(hi);
  let lo = null;
  if (!detailed) {
    lo = new THREE.Group();
    simpleBasket(lo);
    tilt.add(lo);
    hi.visible = false;
  }
  const flame = new THREE.Mesh(
    new THREE.ConeGeometry(0.04, 0.28, 8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.55, 0.15).multiplyScalar(4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  flame.position.y = 0.55;
  tilt.add(flame);
  const s = 0.8 + Math.random() * 0.5;
  g.scale.setScalar(s);
  return { group: g, tilt, flame, envMat, scale: s, hi, lo, waveArms };
}

const rand = (a, b) => a + Math.random() * (b - a);
// the background flock circles the whole cloud world (centred east/south of the home cloud)
const BG_C = { x: 26, z: -25 };

export class Balloons {
  constructor(scene, count, bgCount, boxMin, boxMax, groundAt) {
    this.boxMin = boxMin; this.boxMax = boxMax; this.groundAt = groundAt;
    this.center = boxMin.clone().add(boxMax).multiplyScalar(0.5);
    this.list = [];
    this.visitTimer = 6;
    for (let i = 0; i < count + bgCount; i++) {
      const b = makeBalloon(i, i < count);
      b.bg = i >= count; // background flock: wanders far out, never comes to the cloud
      if (b.bg) { b.scale *= 1.25; b.group.scale.setScalar(b.scale); }
      const ang = Math.random() * Math.PI * 2, r = b.bg ? rand(80, 135) : rand(22, 55);
      const c = b.bg ? BG_C : { x: 0, z: 0 };
      b.pos = new THREE.Vector3(c.x + Math.cos(ang) * r, rand(-3, 13), c.z + Math.sin(ang) * r);
      b.vel = new THREE.Vector3();
      b.acc = new THREE.Vector3();
      b.phase = Math.random() * 100;
      b.yaw = Math.random() * 6.28;
      b.spin = rand(-0.15, 0.15);
      b.mode = 'roam';
      b.wp = new THREE.Vector3();
      b.timer = 0;
      b.burn = 0;
      this.roam(b);
      b.group.position.copy(b.pos);
      scene.add(b.group);
      this.list.push(b);
    }
  }

  roam(b, oppositeOf) {
    let ang = Math.random() * Math.PI * 2;
    if (oppositeOf) ang = Math.atan2(-oppositeOf.z, -oppositeOf.x) + rand(-0.8, 0.8);
    const r = b.bg ? rand(80, 140) : rand(22, 58);
    const c = b.bg ? BG_C : { x: 0, z: 0 };
    b.wp.set(c.x + Math.cos(ang) * r, b.bg ? rand(0, 24) : rand(-3, 13), c.z + Math.sin(ang) * r);
    b.mode = 'roam';
    b.timer = rand(25, 60);
  }

  visit(b) {
    const { boxMin, boxMax } = this;
    b.wp.set(rand(-7, 7), rand(boxMin.y + 2, boxMin.y + 6.5), rand(-7, 7));
    b.mode = 'visit';
    b.timer = 45;
  }

  // The people in the basket wave back (after a short beat, as if they just noticed).
  waveBack(b) {
    if (!b.waveArms?.length || b.waveT > 0) return;
    b.waveDelay = 0.5 + Math.random() * 0.6;
    b.waveT = 3 + Math.random() * 1.5;
  }

  // Air jet from the blow tool shoves balloons too.
  blow(o, d, radius, strength, dt) {
    for (const b of this.list) {
      const v = b.pos.clone().sub(o);
      const t = v.dot(d);
      if (t <= 0) continue;
      const perp = v.addScaledVector(d, -t).length();
      const R = radius + 0.9 * b.scale;
      if (perp > R) continue;
      const f = 1 - perp / R;
      b.vel.addScaledVector(d, strength * 0.35 * f * dt);
      b.spin += (Math.random() - 0.5) * f * dt * 6;
    }
  }

  // w: { wind: Vector3, gust, steer, turb }
  update(dt, time, w, camPos) {
    this.visitTimer -= dt;
    if (this.visitTimer <= 0) {
      this.visitTimer = rand(14, 30);
      const roamers = this.list.filter((b) => b.mode === 'roam' && !b.bg);
      if (roamers.length) this.visit(roamers[(Math.random() * roamers.length) | 0]);
    }
    const desired = new THREE.Vector3(), target = new THREE.Vector3();
    for (const b of this.list) {
      b.timer -= dt;
      const toWp = desired.copy(b.wp).sub(b.pos);
      const dh = Math.hypot(toWp.x, toWp.z);
      if (b.mode === 'visit' && (dh < 2.5 || b.timer < 0)) this.roam(b, b.pos);
      else if (b.mode === 'roam' && (dh < 4 || b.timer < 0)) this.roam(b);
      const c = b.bg ? BG_C : { x: 0, z: 0 };
      const r = Math.hypot(b.pos.x - c.x, b.pos.z - c.z);
      if (r > (b.bg ? 155 : 85)) b.wp.set(c.x, b.wp.y, c.z);

      // horizontal: ride the wind, steer toward the waypoint as much as the weather allows
      const p = b.phase;
      const gx = Math.sin(time * 0.37 + p) * Math.sin(time * 0.91 + p * 1.7);
      const gz = Math.cos(time * 0.29 + p * 0.6) * Math.sin(time * 0.73 + p * 2.3);
      const cruise = b.mode === 'visit' ? 1.3 : 1.0;
      target.set(toWp.x / (dh + 1e-3), 0, toWp.z / (dh + 1e-3)).multiplyScalar(cruise * w.steer);
      target.x += w.wind.x + gx * w.gust;
      target.z += w.wind.z + gz * w.gust;
      const k = Math.min(1, dt * 0.5);
      b.acc.set((target.x - b.vel.x) * k, 0, (target.z - b.vel.z) * k);

      // vertical: burner up, vent down; storms add updrafts/downdrafts
      const wantVy = THREE.MathUtils.clamp(toWp.y * 0.35, -0.9, 0.9);
      const draft = Math.sin(time * 0.53 + p * 3.1) * Math.sin(time * 1.31 + p) * w.turb;
      b.acc.y = (wantVy + draft - b.vel.y) * Math.min(1, dt * 0.7);
      b.burn += ((wantVy - b.vel.y > 0.15 ? 1 : 0) - b.burn) * Math.min(1, dt * 5);

      b.vel.add(b.acc);
      b.pos.addScaledVector(b.vel, dt);
      const floor = this.groundAt(b.pos.x, b.pos.z) + 3;
      if (b.pos.y < floor) { b.pos.y = floor; b.vel.y = Math.max(0, b.vel.y); }
      if (b.pos.y > 30) { b.pos.y = 30; b.vel.y = Math.min(0, b.vel.y); }

      // pose: lean with acceleration, sway harder in rough air
      b.spin *= Math.exp(-dt * 0.3);
      b.yaw += (0.05 + b.spin) * dt;
      b.group.position.copy(b.pos);
      b.group.rotation.y = b.yaw;
      const sway = w.turb * 0.12;
      b.tilt.rotation.x = THREE.MathUtils.clamp(b.acc.z / Math.max(dt, 1e-3) * 0.25, -0.35, 0.35) + Math.sin(time * 1.7 + p) * sway;
      b.tilt.rotation.z = THREE.MathUtils.clamp(-b.acc.x / Math.max(dt, 1e-3) * 0.25, -0.35, 0.35) + Math.sin(time * 1.3 + p * 2) * sway;
      const fl = b.burn * (0.75 + 0.25 * Math.sin(time * 40 + p * 9));
      b.flame.visible = fl > 0.05;
      b.flame.scale.set(fl, fl * (0.8 + Math.random() * 0.5), fl);
      if (b.waveArms) {
        if (b.waveDelay > 0) b.waveDelay -= dt;
        else if (b.waveT > 0) b.waveT -= dt;
        const on = b.waveDelay <= 0 && b.waveT > 0;
        for (const arm of b.waveArms) {
          const { side, ph } = arm.userData;
          const up = on ? side * (2.55 + 0.4 * Math.sin(time * 9 + ph)) : side * 0.12;
          arm.rotation.z += (up - arm.rotation.z) * Math.min(1, dt * 10);
        }
      }
      if (b.lo && camPos) {
        // swap to the detailed basket when the camera gets near (with a little hysteresis)
        const d2 = b.pos.distanceToSquared(camPos);
        const near = b.hi.visible ? d2 < 40 * 40 : d2 < 35 * 35;
        b.hi.visible = near; b.lo.visible = !near;
      }
    }
  }
}
