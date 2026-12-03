// Visible Human thigh as a warped volume: the generic prior (a real thigh) bent toward measured depths.
import * as THREE from 'three';

export async function loadVH(base) {
  const meta = await (await fetch(base + 'vh_meta.json')).json();
  const [rgb, mc] = await Promise.all([loadImg(base + 'vh_rgb.jpg'), loadImg(base + 'vh_mc.png')]);
  const N = meta.N, nz = meta.nz, g = meta.grid;
  const A = pixels(rgb), B = pixels(mc), W = rgb.width;
  const vol = new Uint8Array(N * N * nz * 4), cls = new Uint8Array(N * N * nz);
  for (let k = 0; k < nz; k++) {
    const ox = (k % g) * N, oy = Math.floor(k / g) * N;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const s = ((oy + y) * W + ox + x) * 4, d = (k * N * N + y * N + x);
      vol[d * 4] = A[s]; vol[d * 4 + 1] = A[s + 1]; vol[d * 4 + 2] = A[s + 2]; vol[d * 4 + 3] = B[s];
      cls[d] = B[s + 1];
    }
  }
  // donor anterior skin row per column and slice (rows grow toward the front)
  const skin = new Float32Array(N * nz);
  for (let k = 0; k < nz; k++) for (let x = 0; x < N; x++) {
    let v = -1;
    for (let y = N - 1; y >= 0; y--) if (vol[(k * N * N + y * N + x) * 4 + 3] > 127) { v = y; break; }
    skin[k * N + x] = v < 0 ? -1 : (v + 0.5) / N;
  }
  const W_mm = meta.px_mm * N, L_mm = meta.dz_mm * nz;
  const tex = new THREE.Data3DTexture(vol, N, N, nz);
  tex.format = THREE.RGBAFormat; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.unpackAlignment = 1; tex.needsUpdate = true;
  const clsTex = new THREE.Data3DTexture(cls, N, N, nz);
  clsTex.format = THREE.RedFormat; clsTex.minFilter = clsTex.magFilter = THREE.NearestFilter; clsTex.unpackAlignment = 1; clsTex.needsUpdate = true;
  const skinTex = new THREE.DataTexture(skin, N, nz, THREE.RedFormat, THREE.FloatType);
  skinTex.minFilter = skinTex.magFilter = THREE.LinearFilter; skinTex.needsUpdate = true;
  const D = meta.donor;
  const prof = new Float32Array(nz * 4);
  for (let k = 0; k < nz; k++) { prof[k * 4] = D.cx_u[k]; prof[k * 4 + 1] = D.sheet[k]; prof[k * 4 + 2] = D.rect[k]; prof[k * 4 + 3] = D.femur[k]; }
  const profTex = new THREE.DataTexture(prof, 1, nz, THREE.RGBAFormat, THREE.FloatType);
  profTex.minFilter = profTex.magFilter = THREE.LinearFilter; profTex.needsUpdate = true;
  const kh = new Float32Array(nz * 4);
  const khTex = new THREE.DataTexture(kh, 1, nz, THREE.RGBAFormat, THREE.FloatType);
  khTex.minFilter = khTex.magFilter = THREE.LinearFilter;
  const vh = { meta, N, nz, W_mm, L_mm, vol, cls, skin, tex, clsTex, skinTex, profTex, kh, khTex };
  // dots: + toward the knee; Z mm from the top of the volume
  vh.dotZ = d => (meta.dot0_vm + 10 * d - meta.vm0);
  vh.dots = [-8, -6, -4, -2, 0, 2, 4, 6, 8];
  vh.donorAt = (Z) => { const f = Math.max(0, Math.min(nz - 1.001, Z / meta.dz_mm - 0.5)); const i = Math.floor(f), t = f - i;
    const L = (a) => a[i] * (1 - t) + a[Math.min(nz - 1, i + 1)] * t; return { cx: L(D.cx_u) * W_mm, sheet: L(D.sheet), rect: L(D.rect), femur: L(D.femur) }; };
  vh.skinAt = (Xmm, Z) => { const x = Math.max(0, Math.min(N - 1, Math.round(Xmm / W_mm * N - 0.5))); const k = Math.max(0, Math.min(nz - 1, Math.round(Z / meta.dz_mm - 0.5))); return skin[k * N + x] * W_mm; };
  setMorph(vh, () => 0);
  return vh;
}

// his measured knots, interpolated along Z (mm). Returns {sheet, band, femur, wS, wB, wF}
export function hisAt(vh, Z) {
  const H = vh.meta.his, d = (Z - vh.dotZ(0)) / 10; // dot units (cm)
  const lerpPts = (pts) => { const ks = Object.keys(pts).map(Number).sort((a, b) => a - b);
    if (d <= ks[0]) return pts[ks[0]]; if (d >= ks[ks.length - 1]) return pts[ks[ks.length - 1]];
    for (let i = 0; i < ks.length - 1; i++) if (d <= ks[i + 1]) { const t = (d - ks[i]) / (ks[i + 1] - ks[i]); return pts[ks[i]] * (1 - t) + pts[ks[i + 1]] * t; } };
  const ramp = (lo, hi, f) => d < lo - f || d > hi + f ? 0 : d < lo ? (d - lo + f) / f : d > hi ? (hi + f - d) / f : 1;
  const band = lerpPts(H.band);
  // femur depth: measured between dots -2 and +4; outside, inferred from the band plus the nearest measured band-to-femur gap
  const fk = Object.keys(H.femur).map(Number).sort((a, b) => a - b), lo = fk[0], hi = fk[fk.length - 1];
  const gapLo = H.femur[lo] - H.band[lo], gapHi = H.femur[hi] - H.band[hi];
  const femur = d < lo ? band + gapLo : d > hi ? band + gapHi : lerpPts(H.femur);
  return { sheet: H.sheet, band, femur, femurMeasured: d >= lo && d <= hi, wS: ramp(-8, 8, 5), wB: ramp(-8, 8, 5), wF: ramp(-8, 8, 5) };
}

// morphAt(Zmm) -> 0..1 how much this level has turned into his
export function setMorph(vh, morphAt) {
  const { nz, kh, meta } = vh;
  for (let k = 0; k < nz; k++) {
    const Z = (k + 0.5) * meta.dz_mm, dn = vh.donorAt(Z), h = hisAt(vh, Z), m = morphAt(Z);
    const s = dn.sheet + (h.sheet - dn.sheet) * m * h.wS;
    let b = dn.rect + (h.band - dn.rect) * m * h.wB;
    let f = dn.femur + (h.femur - dn.femur) * m * h.wF;
    b = Math.max(b, s + 2); f = Math.max(f, b + 3);
    kh[k * 4] = s; kh[k * 4 + 1] = b; kh[k * 4 + 2] = f; kh[k * 4 + 3] = m;
  }
  vh.khTex.needsUpdate = true;
}

// effective knots at (X,Z), his-space skin Y; same maths as the shader
export function warpInfo(vh, X, Z) {
  const dn = vh.donorAt(Z), k = Math.max(0, Math.min(vh.nz - 1, Math.round(Z / vh.meta.dz_mm - 0.5)));
  const wl = Math.exp(-Math.pow((X - dn.cx) / 75, 2));
  const Kd = [0, dn.sheet, dn.rect, dn.femur];
  const Kh = [0, ...[0, 1, 2].map(i => Kd[i + 1] + (vh.kh[k * 4 + i] - Kd[i + 1]) * wl)];
  const Sd = vh.skinAt(X, Z), Sh = Sd - (Kd[3] - Kh[3]);
  return { Kd, Kh, Sd, Sh, wl };
}
export function toDonor(vh, X, Y, Z) { // his-space -> donor-space Y
  const { Kd, Kh, Sd, Sh } = warpInfo(vh, X, Z), dh = Sh - Y;
  if (dh >= Kh[3]) return Y;
  let dd;
  if (dh < Kh[1]) dd = dh * Kd[1] / Kh[1];
  else if (dh < Kh[2]) dd = Kd[1] + (dh - Kh[1]) * (Kd[2] - Kd[1]) / (Kh[2] - Kh[1]);
  else dd = Kd[2] + (dh - Kh[2]) * (Kd[3] - Kd[2]) / (Kh[3] - Kh[2]);
  return Sd - dd;
}
export function sampleCPU(vh, X, Y, Z) { // nearest voxel in donor space: [r,g,b,mask,cls]
  const { N, nz, W_mm, meta, vol, cls } = vh;
  const Yd = toDonor(vh, X, Y, Z);
  const x = Math.round(X / W_mm * N - 0.5), y = Math.round(Yd / W_mm * N - 0.5), k = Math.round(Z / meta.dz_mm - 0.5);
  if (x < 0 || y < 0 || k < 0 || x >= N || y >= N || k >= nz) return null;
  const i = k * N * N + y * N + x;
  return [vol[i * 4], vol[i * 4 + 1], vol[i * 4 + 2], vol[i * 4 + 3], cls[i]];
}

const VS = `
out vec3 vPos; out vec3 vEyeL;
uniform vec3 uSize;
void main(){ vPos = position * uSize + uSize*0.5; // local mm, box 0..size
  vEyeL = (inverse(modelMatrix) * vec4(cameraPosition,1.)).xyz * uSize + uSize*0.5; // approx (scale folded into uSize)
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`;

const FS = `
precision highp float; precision highp sampler3D;
in vec3 vPos; in vec3 vEyeL; out vec4 oc; uniform mat4 uMVP;
uniform sampler3D uVol, uCls, uMask; uniform sampler2D uSkin, uProf, uKh; uniform vec3 uShow; uniform int uSM;
uniform vec3 uSize; uniform int uMode; uniform vec4 uP1, uP2; uniform vec2 uSlab; uniform float uGrade, uStep, uExposure;
uniform float uHL; uniform vec2 uHLz; // highlight band of measured region
vec3 toTex(vec3 q){ return vec3(q.x/uSize.x, q.y/uSize.y, q.z/uSize.z); }
vec3 warp(vec3 q){
  float zt = q.z/uSize.z;
  vec4 pr = texture(uProf, vec2(.5, zt)); vec4 kh = texture(uKh, vec2(.5, zt));
  float cx = pr.x*uSize.x; float wl = exp(-pow((q.x-cx)/75., 2.));
  vec3 Kd = pr.yzw; vec3 Kh = mix(Kd, kh.xyz, wl);
  float Sd = texture(uSkin, vec2(q.x/uSize.x, zt)).r * uSize.y;
  if (Sd < 0.) return q;
  float Sh = Sd - (Kd.z - Kh.z); float dh = Sh - q.y;
  if (dh >= Kh.z) return q;
  float dd;
  if (dh < Kh.x) dd = dh*Kd.x/Kh.x;
  else if (dh < Kh.y) dd = Kd.x + (dh-Kh.x)*(Kd.y-Kd.x)/(Kh.y-Kh.x);
  else dd = Kd.y + (dh-Kh.y)*(Kd.z-Kd.y)/(Kh.z-Kh.y);
  return vec3(q.x, Sd-dd, q.z);
}
vec4 S(vec3 q){ return texture(uVol, toTex(warp(q))); }
float cl(vec3 q){ return texture(uCls, toTex(warp(q))).r; }
float A(vec3 q){ if (uSM == 0) return S(q).a; vec2 m = texture(uMask, toTex(warp(q))).rg; return uSM == 1 ? m.r : m.g; }
bool clipped(vec3 p){
  bool c1 = dot(p, uP1.xyz) > uP1.w, c2 = dot(p, uP2.xyz) > uP2.w;
  if (uMode==1) return c1 && c2;
  if (uMode==2) return p.z < uSlab.x || p.z > uSlab.y;
  if (uMode==3) return c1;
  if (uMode==4) return c1 || p.z < uSlab.x || p.z > uSlab.y;
  if (uMode==5) return (c1 && c2) || p.z < uSlab.x || p.z > uSlab.y;
  return false; }
float hash(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,37.719)))*43758.5453); }
void main(){
  vec3 ro = vEyeL, rd = normalize(vPos - vEyeL);
  vec3 t0 = (vec3(0.)-ro)/rd, t1 = (uSize-ro)/rd; vec3 tn = min(t0,t1), tx = max(t0,t1);
  float a = max(max(tn.x,tn.y),tn.z), b = min(min(tx.x,tx.y),tx.z);
  a = max(a, 0.); if (b <= a) discard;
  float st = uStep; float t = a + st*hash(vPos+gl_FragCoord.xyx);
  bool prevClip = true, hit = false, cut = false; vec3 p;
  for (int i=0; i<1400; i++){
    if (t > b) break; p = ro + rd*t; bool cl = clipped(p);
    if (!cl && A(p) > .5) { hit = true; cut = prevClip && i>0; if (i==0) cut = false; break; }
    prevClip = cl; t += st;
  }
  if (!hit) discard;
  // refine surface
  float lo = t-st, hi = t; for (int j=0;j<5;j++){ float m=(lo+hi)*.5; vec3 q=ro+rd*m; if(!clipped(q)&&A(q)>.5) hi=m; else lo=m; } p = ro+rd*hi;
  vec4 s = S(p); vec3 alb = pow(s.rgb, vec3(2.2));
  vec3 n;
  if (cut) {
    if (uMode==2 || uMode==4) { n = abs(p.z-uSlab.x) < abs(p.z-uSlab.y) ? vec3(0,0,-1) : vec3(0,0,1); if (uMode==4 && abs(dot(p,uP1.xyz)-uP1.w) < min(abs(p.z-uSlab.x),abs(p.z-uSlab.y))) n = uP1.xyz; }
    else if (uMode==1) n = abs(dot(p,uP1.xyz)-uP1.w) < abs(dot(p,uP2.xyz)-uP2.w) ? uP1.xyz : uP2.xyz;
    else if (uMode==5) { float e1 = abs(dot(p,uP1.xyz)-uP1.w), e2 = abs(dot(p,uP2.xyz)-uP2.w), e3 = min(abs(p.z-uSlab.x), abs(p.z-uSlab.y));
      n = e1 < e2 ? uP1.xyz : uP2.xyz; if (e3 < min(e1, e2)) n = abs(p.z-uSlab.x) < abs(p.z-uSlab.y) ? vec3(0,0,-1) : vec3(0,0,1); }
    else n = uP1.xyz;
  } else {
    float e = 1.2;
    n = -normalize(vec3(A(p+vec3(e,0,0))-A(p-vec3(e,0,0)), A(p+vec3(0,e,0))-A(p-vec3(0,e,0)), A(p+vec3(0,0,e))-A(p-vec3(0,0,e))) + 1e-5);
    float hc = cl(p); vec3 skinC = pow(vec3(.80,.60,.50), vec3(2.2));
    if (uSM == 1) { vec3 mus = pow(vec3(.62,.24,.22), vec3(2.2)); float bo = texture(uMask, toTex(warp(p))).g; alb = bo > .5 ? pow(vec3(.93,.88,.78), vec3(2.2)) : mix(alb, mus, .45); }
    else if (uSM == 2) alb = pow(vec3(.93,.88,.78), vec3(2.2));
    else if (hc < .5) alb = mix(alb, skinC, .82);           // the real outer skin
    else if (hc > .83) alb = mix(alb, pow(vec3(.93,.88,.78), vec3(2.2)), .55); // bone surface
  }
  float lum = dot(alb, vec3(.3,.59,.11)); alb = mix(alb, mix(vec3(lum), alb, .6)*vec3(.95,.98,1.06), uGrade);
  vec3 v = -rd; vec3 L1 = normalize(vec3(.4,.9,.6)), L2 = normalize(vec3(-.8,-.2,.3)), L3 = normalize(vec3(0,.3,-1.));
  // transform lights to local frame: lights are given in local mm frame for simplicity
  float wrap = cut ? 0. : .45;
  float d1 = max((dot(n,L1)+wrap)/(1.+wrap),0.), d2 = max(dot(n,L2),0.), d3=max(dot(n,L3),0.);
  float ao = 0.; if (!cut) { for (int k=1;k<=5;k++){ float dd=float(k)*2.5; ao += clamp(A(p+n*dd),0.,1.)/float(k); } ao = 1.-ao*.22; } else ao = 1.;
  vec3 h = normalize(L1+v); float sp = pow(max(dot(n,h),0.), cut?80.:28.) * (cut?.45:.10);
  float fr = pow(1.-max(dot(n,v),0.), 3.);
  vec3 c = alb*(d1*vec3(1.,.95,.88)*1.15 + d2*vec3(.45,.55,.85)*.5 + d3*.15 + .16)*ao + sp + fr*(cut? vec3(.02) : vec3(.55,.62,.75)*.28);
  if (!cut) { vec3 inner = pow(texture(uVol, toTex(warp(p - n*2.))).rgb, vec3(2.2)); c += inner*vec3(1.,.4,.3)*.05; }
  if (uHL > 0. && cut) { float zz = p.z; float band = smoothstep(uHLz.x-4., uHLz.x, zz)*(1.-smoothstep(uHLz.y, uHLz.y+4., zz)); c = mix(c*0.55, c, mix(1., band, uHL)); }
  c *= uExposure; c = c/(1.+c*.55);
  oc = vec4(pow(c, vec3(1./2.2)), 1.);
  // write depth so overlays can occlude
  vec4 clip = uMVP * vec4((p/uSize - .5), 1.);
  gl_FragDepth = clip.z/clip.w*.5+.5;
}`;

export function makeVolumeMesh(vh) {
  const size = new THREE.Vector3(vh.W_mm, vh.W_mm, vh.L_mm);
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.BackSide,
    uniforms: { uVol: { value: vh.tex }, uCls: { value: vh.clsTex }, uShow: { value: new THREE.Vector3(1, 1, 1) }, uMask: { value: vh.clsTex }, uSM: { value: 0 }, uSkin: { value: vh.skinTex }, uProf: { value: vh.profTex }, uKh: { value: vh.khTex },
      uSize: { value: size }, uMode: { value: 0 }, uP1: { value: new THREE.Vector4(1, 0, 0, 1e9) }, uP2: { value: new THREE.Vector4(1, 0, 0, 1e9) },
      uSlab: { value: new THREE.Vector2(-1e9, 1e9) }, uGrade: { value: 0.25 }, uStep: { value: 0.7 }, uExposure: { value: 1.3 },
      uHL: { value: 0 }, uMVP: { value: new THREE.Matrix4() }, uHLz: { value: new THREE.Vector2(0, 0) } } });
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.onBeforeRender = (r, s, cam) => { mat.uniforms.uMVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(mesh.matrixWorld); };
  mesh.scale.copy(size);
  // local mm frame (0..W, 0..W, 0..L), Z=0 at the hip. Put the hip up and the front toward +Z world.
  const holder = new THREE.Group();
  holder.add(mesh);
  mesh.position.set(0, 0, 0);
  holder.rotation.set(Math.PI / 2, 0, 0); // local +Z (toward knee) -> world -Y ; local +Y (front) -> world +Z
  vh.mesh = mesh; vh.holder = holder; vh.mat = mat; vh.size = size;
  // convert local mm (box 0..size) to world
  vh.localToWorld = (X, Y, Z) => mesh.localToWorld(new THREE.Vector3(X / size.x - .5, Y / size.y - .5, Z / size.z - .5));
  return holder;
}

// smoothed occupancy masks for the "Muscles" and "Bone" views (R: muscle or bone, G: bone), built on first use
export function ensureMask(vh) {
  if (vh.maskTex) return vh.maskTex;
  const { N, nz, cls } = vh, n = N * N * nz;
  let a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) { const c = cls[i]; a[i] = c >= 128 ? 1 : 0; b[i] = c > 212 ? 1 : 0; }
  const blur = (src) => { // separable [1 2 1]/4 along x, y, z
    const t = new Float32Array(n), st = [1, N, N * N], len = [N, N, nz];
    let s0 = src, d = t;
    for (let ax = 0; ax < 3; ax++) {
      const S = st[ax], L = len[ax];
      for (let i = 0; i < n; i++) { const c = Math.floor(i / S) % L; const l = c > 0 ? s0[i - S] : s0[i], r = c < L - 1 ? s0[i + S] : s0[i]; d[i] = (l + 2 * s0[i] + r) * 0.25; }
      const tmp = s0; s0 = d; d = tmp === src ? new Float32Array(n) : tmp;
    }
    return s0; };
  a = blur(a); b = blur(b);
  const m = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) { m[i * 2] = Math.round(a[i] * 255); m[i * 2 + 1] = Math.round(b[i] * 255); }
  const tex = new THREE.Data3DTexture(m, N, N, nz);
  tex.format = THREE.RGFormat; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.unpackAlignment = 1; tex.needsUpdate = true;
  vh.maskTex = tex; vh.mat.uniforms.uMask.value = tex;
  return tex;
}

function loadImg(src) { return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = rej; i.src = src; }); }
function pixels(img) { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data; }
