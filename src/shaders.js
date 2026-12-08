export const fullscreenVert = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export const cloudFrag = /* glsl */ `
#define MAX_CR 12
uniform sampler3D uDens;
uniform sampler2D uTintMap;  // per-column cloud colour (each island has its own)
uniform sampler2D uTintHigh; // colours of the high-layer clouds (a = how much one is there)
uniform float uHighSplit;    // height where the high layer starts
uniform sampler2D uOcc;      // per-column occupancy: r = any cloud nearby, g = top height (0..1 of the box)
uniform vec4 uCocoon;        // storm-cocoon puzzle: centre xyz, w = active
uniform vec3 uCocoonR;       // its radii
uniform vec4 uIce;           // frozen-cloud puzzle: centre x, z, radius, amount frozen (0..1)
uniform sampler3D uNoise;
uniform sampler2D uDepth;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform vec3 uBoxMin;
uniform vec3 uBoxMax;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uAmbTop;
uniform vec3 uAmbBot;
uniform vec3 uAlbedo;
uniform vec3 uWetCol;
uniform float uTime;
uniform float uStorm;
uniform float uSteps;
uniform float uExt;
uniform vec3 uFlashPos;
uniform float uFlashI;
uniform vec2 uFarOffset;
uniform float uFarSteps;
uniform float uFarOn; // 0 hides the far clouds
// the cloud critters, raymarched in the same pass so they get the same soft light
uniform int uCrN;
uniform vec4 uCrGroup;            // sphere around all of them (w <= 0: none)
uniform mat4 uCrBody[MAX_CR];     // world -> body space (model units: feet at y=0, ~1 tall)
uniform vec4 uCrArmA[MAX_CR];     // left arm: direction in body space, w = reach
uniform vec4 uCrArmB[MAX_CR];     // right arm
uniform vec4 uCrLegA[MAX_CR];     // leg directions in body space
uniform vec4 uCrLegB[MAX_CR];
uniform vec4 uCrFace[MAX_CR];     // x,y: eye openness (0 shut, 1 open), z: mouth 0 smile .. 1 'o', w: 1 = a cloud creator
uniform vec4 uCrCol[MAX_CR];      // body colour, w = size (model units -> world)
uniform vec4 uCrBound[MAX_CR];    // world centre + radius
varying vec2 vUv;

vec3 gCol = vec3(1.0);  // colour of the cloud at the current sample (set by density)

float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }

float density(vec3 p, out float wet) {
  vec3 sz = uBoxMax - uBoxMin;
  wet = 0.0;
  if (any(lessThan(p, uBoxMin)) || any(greaterThan(p, uBoxMax))) return 0.0;
  vec3 q = p;
  if (uStorm > 0.01) {
    vec3 wv = texture(uNoise, p * 0.035 + vec3(uTime * 0.02, uTime * 0.013, -uTime * 0.017)).rgb - 0.5;
    q += wv * uStorm * 2.2;
  }
  vec3 uvw = (q - uBoxMin) / sz;
  vec2 s = texture(uDens, uvw).rg;
  wet = s.g;
  float d = s.r;
  // soft fade at the sides of the world grid so it never reads as a box
  vec2 em = min(uvw.xz, 1.0 - uvw.xz) * sz.xz;
  d *= smoothstep(0.0, 2.5, min(em.x, em.y));
  d *= 1.0 - smoothstep(0.82, 1.0, uvw.y); // soft top instead of a hard ceiling
  if (d < 0.004) return 0.0;
  gCol = texture(uTintMap, uvw.xz).rgb;
  vec4 th = texture(uTintHigh, uvw.xz);
  if (th.a > 0.01) gCol = mix(gCol, th.rgb, th.a * smoothstep(uHighSplit - 0.8, uHighSplit + 0.4, p.y));
  float spd = 1.0 + uStorm * 3.5;
  vec3 nq = p * 0.21 + vec3(uTime * 0.011, -uTime * 0.007, uTime * 0.009) * spd;
  vec4 n = texture(uNoise, nq);
  float w = n.g * 0.58 + n.b * 0.28 + n.a * 0.14;
  float er = 0.62;
  float dd = clamp((d - w * er) / (1.0 - w * er * 0.7), 0.0, 1.0);
  if (uIce.w > 0.0) {
    // frozen: hard, crystalline edges instead of soft fluff
    float ice = uIce.w * (1.0 - smoothstep(uIce.z - 1.0, uIce.z + 0.5, length(p.xz - uIce.xy)));
    dd = mix(dd, smoothstep(0.18, 0.4, dd), ice);
  }
  return dd;
}

// ---- critter shape: soft blobs merged together, then billowy fluff on the surface ----
float sdEll(vec3 p, vec3 r) { float k0 = length(p / r), k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / k1; }
float sdCap(vec3 p, vec3 a, vec3 b, float ra, float rb) {
  vec3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}
float smin(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(b, a, h) - k * h * (1.0 - h); }

float crSdf(int k, vec3 wp, out vec3 lp, out float eb) {
  vec3 p = (uCrBody[k] * vec4(wp, 1.0)).xyz;
  lp = p;
  float d = sdEll(p - vec3(0.0, 0.47, 0.0), vec3(0.36, 0.4, 0.31));
  eb = d;
  vec3 q = vec3(abs(p.x), p.y, p.z);
  float creator = step(0.5, uCrFace[k].w), diss = clamp(uCrFace[k].w - 1.0, 0.0, 1.0);
  if (creator > 0.5) {
    // a cloud creator: a big round body under a tall, billowing cumulus crown (a little cloud of its own)
    float body = sdEll(p - vec3(0.0, 0.47, 0.0), vec3(0.45, 0.46, 0.41));
    d = smin(d, body, 0.1);
    eb = body;
    d = smin(d, length(p - vec3(0.0, 1.0, -0.03)) - 0.2, 0.1);
    d = smin(d, length(q - vec3(0.2, 0.9, -0.02)) - 0.15, 0.08);
    d = smin(d, length(q - vec3(0.34, 0.78, -0.04)) - 0.11, 0.07);
    d = smin(d, length(p - vec3(0.06, 1.22, -0.05)) - 0.12, 0.08);
    d = smin(d, length(p - vec3(-0.1, 1.15, 0.04)) - 0.1, 0.07);
  } else {
    d = smin(d, length(q - vec3(0.2, 0.83, -0.02)) - 0.1, 0.07);
    d = smin(d, length(q - vec3(0.25, 0.92, -0.03)) - 0.072, 0.05);
    d = smin(d, length(q - vec3(0.29, 0.99, -0.04)) - 0.05, 0.04);
  }
  vec4 A = uCrArmA[k], B = uCrArmB[k];
  vec3 pa = vec3(-0.33, 0.5, 0.03), pb = vec3(0.33, 0.5, 0.03);
  d = smin(d, sdCap(p, pa, pa + A.xyz * 0.23 * A.w, 0.105 * A.w, 0.08 * A.w), 0.08);
  d = smin(d, sdCap(p, pb, pb + B.xyz * 0.23 * B.w, 0.105 * B.w, 0.08 * B.w), 0.08);
  vec3 la = vec3(-0.15, 0.17, 0.0), lb = vec3(0.15, 0.17, 0.0);
  d = smin(d, sdCap(p, la + uCrLegA[k].xyz * 0.02, la + uCrLegA[k].xyz * 0.085, 0.1, 0.085), 0.07);
  d = smin(d, sdCap(p, lb + uCrLegB[k].xyz * 0.02, lb + uCrLegB[k].xyz * 0.085, 0.1, 0.085), 0.07);
  // fluff rides along with the body (so it squashes too), drifting slowly; the face stays smooth
  vec3 np = p + float(k) * 3.17;
  vec4 n = texture(uNoise, np * 0.95 + vec3(0.0, uTime * 0.025, 0.0));
  vec4 n2 = texture(uNoise, np * 2.4 - vec3(uTime * 0.02, 0.0, 0.0));
  float face = smoothstep(0.1, 0.24, p.z) * (1.0 - smoothstep(0.18, 0.3, length(vec2(p.x * 0.8, p.y - 0.52))));
  float bump = (n.g * 0.65 + n.b * 0.35) * 0.085 + n2.b * 0.03 - 0.035;
  // a dissolving creator goes wispy as it turns into cloud
  return d + bump * (1.0 - 0.85 * face) * (1.0 + 2.5 * diss) + diss * 0.05;
}
float crDens(float sd) { return smoothstep(0.035, -0.05, sd); }

// distance from p to the nearest critter's bounding sphere (negative inside)
float crNear(vec3 p) {
  float m = 1e9;
  for (int k = 0; k < MAX_CR; k++) {
    if (k >= uCrN) break;
    m = min(m, length(p - uCrBound[k].xyz) - uCrBound[k].w);
  }
  return m;
}

float baseDensity(vec3 p) {
  return texture(uDens, (p - uBoxMin) / (uBoxMax - uBoxMin)).r;
}

float lightMarch(vec3 p) {
  float acc = 0.0, s = 0.22;
  vec3 q = p;
  for (int i = 0; i < 5; i++) { q += uSunDir * s; acc += baseDensity(q) * s; s *= 1.7; }
  return acc;
}

// ---- distant clouds: islands of cloud in a wide ring around the world, shaped and lit like the near ones ----
const float FAR_BOT = 0.5;
const float FAR_TOP = 14.0;
vec3 gFarCol = vec3(1.0);
vec3 farPalette(float h) {
  // the same pastel family as the cloud islands
  vec3 c0 = vec3(1.0, 0.56, 0.8), c1 = vec3(0.45, 0.64, 1.0), c2 = vec3(0.45, 0.92, 0.84);
  vec3 c3 = vec3(1.0, 0.88, 0.5), c4 = vec3(0.74, 0.6, 1.0), c5 = vec3(1.0, 0.66, 0.55);
  float f = fract(h) * 6.0;
  vec3 a = f < 1.0 ? c0 : f < 2.0 ? c1 : f < 3.0 ? c2 : f < 4.0 ? c3 : f < 5.0 ? c4 : c5;
  vec3 b = f < 1.0 ? c1 : f < 2.0 ? c2 : f < 3.0 ? c3 : f < 4.0 ? c4 : f < 5.0 ? c5 : c0;
  return mix(a, b, smoothstep(0.75, 1.0, fract(f)));
}
float farDensity(vec3 p) {
  vec2 q = p.xz + uFarOffset;
  float r = length(p.xz - vec2(26.0, -25.0));
  float cov = texture(uNoise, vec3(q * 0.0045, 0.37)).r * 0.65 + texture(uNoise, vec3(q * 0.011, 0.71)).r * 0.35;
  cov = cov * smoothstep(95.0, 130.0, r) * (1.0 - smoothstep(270.0, 340.0, r));
  float c = smoothstep(0.48, 0.7, cov);
  if (c <= 0.0) return 0.0;
  // lumpy, towering tops and a flat-ish base, like the near islands
  float lumpTop = texture(uNoise, vec3(q * 0.03, 0.13)).r;
  float top = FAR_BOT + 1.5 + c * (FAR_TOP - FAR_BOT - 3.0) * (0.55 + 0.6 * lumpTop);
  float h = (p.y - FAR_BOT) / (top - FAR_BOT);
  if (h < 0.0 || h > 1.0) return 0.0;
  float d = c * smoothstep(0.0, 0.1, h) * (1.0 - smoothstep(0.45, 1.0, h)) * 1.3;
  // the same billowy Worley erosion as the near clouds, at a scale that reads from afar
  vec3 np = (p + vec3(uFarOffset.x, 0.0, uFarOffset.y)) * 0.042 + vec3(uTime * 0.003, 0.0, 0.0);
  vec4 n = texture(uNoise, np);
  float w = n.g * 0.58 + n.b * 0.28 + n.a * 0.14;
  float dd = clamp((d - w * 0.5) / (1.0 - w * 0.5 * 0.7), 0.0, 1.0);
  gFarCol = farPalette(texture(uNoise, vec3(q * 0.0025, 0.53)).r * 2.3);
  return dd;
}

// returns rgb = light, a = transmittance; tHit = first dense distance
vec4 marchFar(vec3 ro, vec3 rd, float sceneT, out float tHit, float jit, float ph) {
  tHit = 1e9;
  if (uFarOn < 0.5) return vec4(0, 0, 0, 1);
  float ta, tb;
  if (abs(rd.y) < 1e-4) {
    if (ro.y < FAR_BOT || ro.y > FAR_TOP) return vec4(0, 0, 0, 1);
    ta = 0.0; tb = 1e9;
  } else {
    float t0 = (FAR_BOT - ro.y) / rd.y, t1 = (FAR_TOP - ro.y) / rd.y;
    ta = max(min(t0, t1), 0.0); tb = max(t0, t1);
  }
  tb = min(min(tb, 340.0), sceneT);
  if (tb <= ta) return vec4(0, 0, 0, 1);
  float stepL = max((tb - ta) / uFarSteps, 0.8);
  float fine = min(stepL, 0.7);
  float t = ta + stepL * jit;
  float T = 1.0;
  vec3 L = vec3(0.0);
  bool inside = false;
  for (int i = 0; i < 110; i++) {
    if (t > tb || T < 0.03) break;
    vec3 p = ro + rd * t;
    float d = farDensity(p);
    if (d > 0.01 && !inside) {
      // found a cloud: back up and walk through it in small steps
      inside = true;
      t = max(ta, t - stepL) + fine * jit;
      stepL = fine;
      continue;
    }
    if (d > 0.01) {
      if (tHit > 1e8) tHit = t;
      vec3 alb = gFarCol;
      float h = clamp((p.y - FAR_BOT) / (FAR_TOP - FAR_BOT), 0.0, 1.0);
      // light through the cloud toward the sun (two taps), powder darkening, ambient by height: as near clouds
      float ld = farDensity(p + uSunDir * 1.2) * 1.2 + farDensity(p + uSunDir * 3.0) * 1.8;
      float lt = exp(-ld * 1.6) + 0.3 * exp(-ld * 0.3);
      float powder = 1.0 - exp(-d * 5.0);
      vec3 amb = mix(uAmbBot, uAmbTop, smoothstep(0.0, 0.8, h));
      vec3 S = alb * (uSunCol * lt * ph * mix(0.55, 1.0, powder) + amb * (0.55 + 0.45 * h));
      vec3 fd = p - uFlashPos;
      S += alb * uFlashI * 4.0 / (1.0 + dot(fd, fd) * 0.02);
      float tr = exp(-d * 1.6 * stepL);
      L += T * S * (1.0 - tr);
      T *= tr;
    }
    t += stepL;
  }
  return vec4(L, T);
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec4 vp = uInvProj * vec4(ndc, 1.0, 1.0);
  vec3 rd = normalize(mat3(uCamWorld) * (vp.xyz / vp.w));
  vec3 ro = uCamPos;

  float dz = texture(uDepth, vUv).r;
  float sceneT = 1e6;
  if (dz < 0.99999) {
    vec4 c = uInvProj * vec4(ndc, dz * 2.0 - 1.0, 1.0);
    sceneT = length(c.xyz / c.w);
  }
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float ct = dot(rd, uSunDir);
  float ph = mix(hg(ct, 0.6), hg(ct, -0.2), 0.4) * 12.566 * 0.35 + 0.25;

  float farHit;
  vec4 far = marchFar(ro, rd, sceneT, farHit, jit, ph);

  vec3 inv = 1.0 / rd;
  vec3 t0 = (uBoxMin - ro) * inv, t1 = (uBoxMax - ro) * inv;
  vec3 tmin = min(t0, t1), tmax = max(t0, t1);
  float tn = max(max(max(tmin.x, tmin.y), tmin.z), 0.0);
  float tf = min(min(min(tmax.x, tmax.y), tmax.z), sceneT);

  // the critters' group sphere widens the march range (they can hop out of the box)
  float ca = 1e9, cb = -1e9;
  if (uCrN > 0 && uCrGroup.w > 0.0) {
    vec3 oc = ro - uCrGroup.xyz;
    float b = dot(oc, rd), c = dot(oc, oc) - uCrGroup.w * uCrGroup.w, h = b * b - c;
    if (h > 0.0) { h = sqrt(h); ca = max(-b - h, 0.0); cb = min(-b + h, sceneT); }
  }
  bool hasCr = cb > ca;
  const float FINE = 0.02;
  float tStart = tf > tn ? tn : 1e9, tEnd = tf > tn ? tf : -1e9;
  if (hasCr) { tStart = min(tStart, ca); tEnd = max(tEnd, cb); }

  float T = 1.0;
  vec3 L = vec3(0.0);
  if (tEnd > tStart) {
    float stepL = clamp((tf - tn) / uSteps, 0.06, 0.4);
    float t = tStart + stepL * jit;
    vec3 sz = uBoxMax - uBoxMin;
    for (int i = 0; i < 420; i++) {
      if (t > tEnd || T < 0.012) break;
      vec3 p = ro + rd * t;
      // near a critter: fine steps; otherwise never stride into one
      float dNear = (hasCr && t >= ca - 0.5 && t <= cb) ? crNear(p) : 1e9;
      bool inCr = dNear < 0.0;
      float sl = inCr ? FINE : min(stepL, max(dNear, FINE));
      float wet = 0.0;
      float d = (t >= tn && t <= tf) ? density(p, wet) : 0.0;
      float dc = 0.0, eb = 0.0, footMix = 0.0, cloudAdd = 0.0;
      vec3 lp = vec3(0.0);
      int kc = 0;
      if (inCr) {
        for (int k = 0; k < MAX_CR; k++) {
          if (k >= uCrN) break;
          float bd = length(p - uCrBound[k].xyz);
          if (bd > uCrBound[k].w) continue;
          vec3 lpk; float ebk;
          float sd = crSdf(k, p, lpk, ebk);
          // Merge with the cloud below: smooth-union the critter with the cloud surface (the cloud's density works
          // as a rough distance field), so the cloud swells up to meet the feet and the feet flow down into it.
          // Only the extra 'fillet' between the two counts here; the cloud itself is drawn by the cloud term.
          float fw = 1.0 - smoothstep(0.02, 0.38, lpk.y);  // only around the feet
          float sc = (0.34 - d) * 1.1;                      // cloud surface distance (model units, roughly)
          float kb = 0.26 * fw;
          float su = kb > 0.002 ? smin(sd, sc, kb) : sd;
          float fm = fw * smoothstep(-0.05, 0.1, sd - sc); // nearer the cloud than the body: it's cloud now
          float body = crDens(sd) * (1.0 - clamp(uCrFace[k].w - 1.0, 0.0, 1.0) * 0.85); // dissolving creators thin out
          // The fillet, and the parts of the feet / roots that are down in the cloud, are drawn as cloud: same
          // density, same light, so the creature grows out of the cloud instead of standing on a pedestal.
          // (Faded out well inside the creature's bounds, so there's no edge where the bounds cut it off.)
          float edgeFade = 1.0 - smoothstep(0.7, 0.95, bd / uCrBound[k].w);
          cloudAdd = max(cloudAdd, max(crDens(su) - crDens(sc), body * fm) * edgeFade);
          float dk = body * (1.0 - fm);
          if (dk > dc) { dc = dk; lp = lpk; eb = ebk; footMix = 0.0; kc = k; }
        }
      }
      d += cloudAdd * 0.85;
      if (d > 0.002 || dc > 0.002) {
        float ld = lightMarch(p);
        float lt = exp(-ld * uExt * 0.85) + 0.3 * exp(-ld * uExt * 0.15);
        vec3 fd = p - uFlashPos;
        float flash = uFlashI * 6.0 / (1.0 + dot(fd, fd) * 0.6);
        float size = uCrCol[kc].w;
        float sigC = d * uExt, sigK = dc * 60.0 / max(size, 0.2);
        vec3 S = vec3(0.0);
        vec3 cloudAlb = gCol;
        if (d > 0.002) {
          float h = clamp((p.y - uBoxMin.y) / 8.0, 0.0, 1.0);
          float powder = 1.0 - exp(-d * 5.0);
          float wv = smoothstep(0.12, 0.85, wet);
          vec3 alb = mix(cloudAlb, uWetCol, wv);
          // storm-cocoon shell: dark and brooding
          if (uCocoon.w > 0.0) {
            float q = length((p - uCocoon.xyz) / uCocoonR);
            alb = mix(alb, vec3(0.3, 0.27, 0.42), 0.8 * smoothstep(0.7, 0.8, q) * (1.0 - smoothstep(1.05, 1.15, q)));
          }
          // frozen cloud: pale icy blue with twinkling crystal glints
          float iceK = 0.0;
          if (uIce.w > 0.0) {
            iceK = uIce.w * (1.0 - smoothstep(uIce.z - 1.0, uIce.z + 0.5, length(p.xz - uIce.xy)));
            alb = mix(alb, vec3(0.62, 0.84, 1.0), 0.85 * iceK);
          }
          vec3 amb = mix(uAmbBot, uAmbTop, smoothstep(0.0, 0.85, h));
          vec3 Sc = alb * (uSunCol * lt * ph * mix(0.55, 1.0, powder) * (1.0 - 0.55 * wv)
                          + amb * (0.55 + 0.45 * h) * (1.0 - 0.45 * wv));
          Sc += mix(alb, vec3(1.0), 0.4) * vec3(1.0, 0.86, 1.0) * flash;
          if (iceK > 0.0) {
            vec4 gn = texture(uNoise, p * 0.45);
            float tw = 0.5 + 0.5 * sin(uTime * 2.5 + gn.r * 40.0);
            Sc += vec3(2.4, 2.8, 3.2) * smoothstep(0.9, 0.97, gn.a) * tw * iceK * powder;
          }
          S += Sc * sigC;
        }
        if (dc > 0.002) {
          // body colour: lighter on top, deeper underneath, soft rosy cheeks; feet take on the cloud's colour
          vec3 bc = uCrCol[kc].rgb;
          vec3 alb = mix(bc * 0.82, mix(bc, vec3(1.0), 0.25), smoothstep(0.08, 0.8, lp.y));
          alb = mix(alb, cloudAlb, footMix);
          vec3 ck = vec3(abs(lp.x) - 0.2, lp.y - 0.47, lp.z - 0.26);
          alb = mix(alb, vec3(1.0, 0.36, 0.5), 0.85 * exp(-dot(ck, ck) / 0.005));
          // face painted into the fluff (only in a thin shell at the body surface, so arms in front stay clean)
          vec4 F = uCrFace[kc];
          float shell = smoothstep(-0.11, -0.05, eb) * (1.0 - smoothstep(0.015, 0.035, eb)) * smoothstep(0.1, 0.18, lp.z);
          float glow = 0.0;
          for (int e2 = 0; e2 < 2; e2++) {
            float sx = e2 == 0 ? -1.0 : 1.0;
            float op = e2 == 0 ? F.x : F.y;
            vec2 e = vec2((lp.x - sx * 0.125) / 0.062, (lp.y - 0.57) / max(0.07 * op, 0.011));
            float eye = (1.0 - smoothstep(0.62, 1.05, length(e))) * shell;
            if (F.w > 0.5) {
              // creators have closed, happy ^ ^ eyes
              vec2 ea = vec2(lp.x - sx * 0.13, lp.y - 0.555);
              eye = (1.0 - smoothstep(0.006, 0.013, abs(length(ea) - 0.045))) * step(0.0, ea.y) * shell;
            }
            alb = mix(alb, vec3(0.025, 0.025, 0.09), eye);
            vec2 hp = vec2(lp.x - sx * 0.125 - 0.02, lp.y - 0.57 - 0.026 * op);
            glow += (1.0 - smoothstep(0.006, 0.02, length(hp))) * eye * smoothstep(0.45, 0.85, op);
          }
          vec2 m = vec2(lp.x, lp.y - 0.52);
          float smile = (1.0 - smoothstep(0.005, 0.012, abs(length(m) - 0.032))) * step(m.y, 0.002);
          float oh = 1.0 - smoothstep(0.014, 0.024, length(vec2(m.x, (m.y + 0.018) * 0.8)));
          alb = mix(alb, vec3(0.08, 0.035, 0.12), mix(smile, oh, F.z) * shell);
          // light soaks through: shallow self-shadow plus a multiple-scattering floor keeps it soft
          vec3 dummy; float de;
          float od = crDens(crSdf(kc, p + uSunDir * 0.05 * size, dummy, de)) + crDens(crSdf(kc, p + uSunDir * 0.14 * size, dummy, de))
                   + crDens(crSdf(kc, p + uSunDir * 0.3 * size, dummy, de));
          float self = exp(-od * 1.2) * 0.75 + 0.25;
          vec3 amb = mix(uAmbBot, uAmbTop, clamp(0.35 + lp.y * 0.6, 0.0, 1.0));
          vec3 Sk = alb * (uSunCol * lt * self * (0.3 + 0.5 * ph) + amb * 1.05) + alb * flash * 0.5 + vec3(2.6, 2.6, 2.9) * glow;
          Sk += alb * step(0.5, F.w) * 1.4; // creators glow
          S += Sk * sigK;
        }
        float sig = sigC + sigK;
        S /= sig;
        float tr = exp(-sig * sl);
        L += T * S * (1.0 - tr);
        T *= tr;
        t += sl;
      } else if (!inCr && t >= tn && t <= tf) {
        // empty here: if this column (and its neighbours) has no cloud up to this height, stride ahead
        vec2 uv = (p.xz - uBoxMin.xz) / sz.xz;
        vec2 o = texture(uOcc, uv).rg;
        bool clear = o.r < 0.5 || (p.y - uBoxMin.y) > o.g * sz.y + 0.4;
        t += clear ? min(max(stepL * 3.0, 0.9), max(dNear, FINE)) : sl * 1.6;
      } else {
        t += inCr ? sl : sl * 1.6;
      }
    }
  }
  // order the two layers by which one the ray meets first
  if (farHit < tn) gl_FragColor = vec4(far.rgb + far.a * L, far.a * T);
  else gl_FragColor = vec4(L + T * far.rgb, T * far.a);
}
`;

export const compositeFrag = /* glsl */ `
uniform sampler2D uScene;
uniform sampler2D uCloud;
uniform float uFlash;
uniform float uExposure;
uniform float uCutout; // 1: the clouds alone on a transparent background
varying vec2 vUv;

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 toSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
  vec4 c = texture(uCloud, vUv);
  vec3 s = texture(uScene, vUv).rgb;
  if (uCutout > 0.5) {
    float a = 1.0 - c.a;
    vec3 cc = aces(c.rgb / max(a, 1e-3) * uExposure);
    gl_FragColor = vec4(toSRGB(cc) * a, a); // premultiplied
    return;
  }
  vec3 col = s * c.a + c.rgb;
  col *= uExposure * (1.0 + uFlash * 0.35);
  col = aces(col);
  vec2 q = vUv - 0.5;
  col *= 1.0 - dot(q, q) * 0.35;
  gl_FragColor = vec4(toSRGB(col), 1.0);
}
`;

export const skyVert = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize((modelMatrix * vec4(position, 0.0)).xyz);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position.z = gl_Position.w; // far plane
}
`;

export const skyFrag = /* glsl */ `
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uBelow;
uniform vec3 uSunDir;
uniform float uStorm;
uniform float uFlash;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float y = d.y;
  vec3 col = y > 0.0 ? mix(uHorizon, uZenith, pow(y, 0.4)) : mix(uHorizon, uBelow, pow(-y, 0.5));
  float s = max(dot(d, uSunDir), 0.0);
  col += vec3(1.0, 0.85, 0.85) * (pow(s, 8.0) * 0.35 + pow(s, 200.0) * 2.0) * (1.0 - uStorm * 0.9);
  col *= 1.0 - uStorm * 0.62;
  col += vec3(0.9, 0.8, 1.0) * uFlash * 0.35;
  gl_FragColor = vec4(col, 1.0);
}
`;

export const groundVert = /* glsl */ `
varying vec3 vW;
varying vec3 vN;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const groundCommon = /* glsl */ `
uniform sampler3D uDens;
uniform vec3 uBoxMin;
uniform vec3 uBoxMax;
uniform vec3 uFog;
uniform vec3 uCam;
uniform vec3 uSunDir;
uniform vec3 uFlashPos;
uniform float uFlashI;
uniform float uStorm;
uniform float uTime;
uniform float uSea;
varying vec3 vW;
varying vec3 vN;

float cloudShadow(vec3 w) {
  vec3 sz = uBoxMax - uBoxMin;
  float acc = 0.0;
  float tStart = (uBoxMin.y - w.y) / uSunDir.y;
  for (int i = 0; i < 6; i++) {
    vec3 p = w + uSunDir * (tStart + (float(i) + 0.5) * sz.y / uSunDir.y / 6.0);
    vec3 uvw = (p - uBoxMin) / sz;
    if (all(greaterThan(uvw, vec3(0.0))) && all(lessThan(uvw, vec3(1.0)))) acc += texture(uDens, uvw).r;
  }
  return mix(1.0, 0.4, clamp(acc / 3.0, 0.0, 1.0));
}
vec3 lightUp(vec3 col, vec3 n, float shade) {
  float diff = max(dot(n, uSunDir), 0.0) * shade;
  vec3 sun = vec3(1.0, 0.82, 0.84) * 1.5 * (1.0 - 0.7 * uStorm);
  vec3 amb = mix(vec3(0.35, 0.3, 0.4), vec3(0.7, 0.65, 0.78), n.y * 0.5 + 0.5) * 0.5 * (1.0 - 0.45 * uStorm);
  vec3 c = col * (sun * diff + amb);
  vec3 fd = vW - uFlashPos;
  c += col * vec3(0.9, 0.8, 1.0) * uFlashI * 6.0 / (1.0 + dot(fd, fd) * 0.01);
  return c;
}
vec3 fogIt(vec3 c) {
  float dist = length(vW - uCam);
  float f = 1.0 - exp(-dist * 0.0055);
  return mix(c, uFog * (1.0 - uStorm * 0.58), f) + vec3(0.9, 0.8, 1.0) * uFlashI * 0.3 * f;
}
`;

export const groundFrag = groundCommon + /* glsl */ `
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  vec3 n = normalize(vN);
  float slope = 1.0 - n.y;
  float h = vW.y - uSea;
  float m = vnoise(vW.xz * 0.08) * 0.6 + vnoise(vW.xz * 0.35) * 0.4;
  vec3 meadow = mix(vec3(0.07, 0.36, 0.04), vec3(0.2, 0.5, 0.05), m);
  vec3 forest = vec3(0.03, 0.14, 0.05);
  vec3 col = mix(meadow, forest, smoothstep(0.45, 0.75, vnoise(vW.xz * 0.05 + 3.0)) * smoothstep(2.0, 8.0, h));
  col = mix(col, vec3(0.22, 0.2, 0.2), smoothstep(0.45, 0.7, slope));
  col = mix(vec3(0.7, 0.58, 0.45), col, smoothstep(0.4, 1.6, h));
  col *= mix(1.0, 0.6, uStorm * 0.5);
  vec3 c = lightUp(col, n, cloudShadow(vW));
  gl_FragColor = vec4(fogIt(c), 1.0);
}
`;

export const oceanFrag = groundCommon + /* glsl */ `
void main() {
  vec2 p = vW.xz;
  float spd = 1.0 + uStorm * 2.5;
  float camD = length(uCam - vW);
  float amp = (0.05 + uStorm * 0.12) * (1.0 - smoothstep(30.0, 140.0, camD));
  vec3 n = normalize(vec3(
    (sin(p.x * 0.35 + uTime * 0.9 * spd) + sin(p.x * 0.9 + p.y * 0.4 - uTime * 1.6 * spd)) * amp,
    1.0,
    (cos(p.y * 0.3 + uTime * 0.7 * spd) + sin(p.y * 1.1 - p.x * 0.3 + uTime * 1.3 * spd)) * amp));
  vec3 v = normalize(uCam - vW);
  float fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
  vec3 deep = mix(vec3(0.01, 0.13, 0.3), vec3(0.05, 0.08, 0.12), uStorm);
  vec3 skyRef = mix(vec3(0.4, 0.6, 1.0), vec3(0.28, 0.3, 0.42), uStorm);
  vec3 c = mix(deep, skyRef, 0.05 + 0.45 * fres);
  vec3 r = reflect(-v, n);
  c += vec3(1.0, 0.8, 0.85) * pow(max(dot(r, uSunDir), 0.0), 120.0) * 3.0 * (1.0 - uStorm);
  c *= cloudShadow(vW) * 0.4 + 0.6;
  vec3 fd = vW - uFlashPos;
  c += vec3(0.9, 0.8, 1.0) * uFlashI * 2.0 / (1.0 + dot(fd, fd) * 0.01);
  gl_FragColor = vec4(fogIt(c), 1.0);
}
`;
