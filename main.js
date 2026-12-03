import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadAtlas, makeProbe, MeshBMode, peel, makeGhostMaterial } from './atlas.js';
import { loadVH, makeVolumeMesh, setMorph, hisAt, warpInfo, sampleCPU, ensureMask } from './vh.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
renderer.setClearColor(0x0E1013, 1);
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setScissorTest(true);
addEventListener('resize', () => renderer.setSize(innerWidth, innerHeight, false));

const state = { act: 1, atlas: null, vh: null };

// ---------- shared scenes ----------
const sceneA = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
sceneA.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
sceneA.add(new THREE.HemisphereLight(0xdfe8ff, 0x201812, 0.5));
const key = new THREE.DirectionalLight(0xfff1e0, 2.2); key.position.set(1.5, 2.5, 2.5); sceneA.add(key);
const rim = new THREE.DirectionalLight(0x9fb8ff, 1.6); rim.position.set(-2, 1.5, -2); sceneA.add(rim);
const sceneV = new THREE.Scene();

const camA = new THREE.PerspectiveCamera(28, 1, 0.01, 20); camA.position.set(1.15, 1.25, 3.3);
const ctlA = new OrbitControls(camA, $('#slot-atlas')); ctlA.target.set(0, 0.92, 0); ctlA.enableDamping = true; ctlA.minDistance = 0.4; ctlA.maxDistance = 6; ctlA.update();
const camG = new THREE.PerspectiveCamera(26, 0.5, 0.01, 20);
const camT = new THREE.PerspectiveCamera(24, 1, 0.01, 20);
const camX = new THREE.PerspectiveCamera(30, 1, 1, 20000);
const ctlX = new OrbitControls(camX, $('#slot-explore')); ctlX.enableDamping = true;

function slotRect(el) { const r = el.getBoundingClientRect(); return r; }
function renderSlot(el, scene, cam) {
  const r = slotRect(el); if (r.width < 2 || r.height < 2) return null;
  const H = innerHeight;
  renderer.setViewport(r.left, H - r.bottom, r.width, r.height);
  renderer.setScissor(r.left, H - r.bottom, r.width, r.height);
  cam.aspect = r.width / r.height; cam.updateProjectionMatrix();
  renderer.render(scene, cam); return r;
}

// ---------- steps ----------
document.querySelectorAll('#steps button').forEach(b => b.onclick = () => goAct(+b.dataset.act));
function goAct(n) {
  if (n >= 2 && !state.vh) return;
  state.act = n;
  document.querySelectorAll('.act').forEach(s => s.hidden = s.id !== 'act' + n);
  document.querySelectorAll('#steps button').forEach(b => b.classList.toggle('on', +b.dataset.act === n));
  if (n === 2) startScan();
  if (n === 3) enterExplore();
  if (state.atlas) { setGuideLook(n === 2); if (n === 1) showLayers('atlas'); }
}
$('#go2').onclick = () => goAct(2); $('#go3').onclick = () => goAct(3);
$('#credits-btn').onclick = () => { const p = $('#credits'); p.hidden = !p.hidden; $('#credits-btn').setAttribute('aria-expanded', String(!p.hidden)); };

// =============== ACT 1 ===============
const probe = makeProbe(); probe.visible = false; sceneA.add(probe);
const bm1 = new MeshBMode(null, $('#bmode1'));
const usTex = new THREE.CanvasTexture($('#bmode1')); usTex.colorSpace = THREE.SRGBColorSpace;
probe.userData.planeMat.map = usTex; probe.userData.planeMat.needsUpdate = true;
const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
const mouse = new THREE.Vector2(); let hover = null, needScan = false, spin = 0, turn = 0, probeDrag = false, lastScan = 0;
const slotA = $('#slot-atlas');
const setMouse = (e) => { const r = slotA.getBoundingClientRect(); mouse.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); };
// press on the body = grab the probe; press elsewhere = rotate the view
slotA.addEventListener('pointerdown', (e) => {
  if (!state.atlas || e.button !== 0) return; setMouse(e);
  ray.setFromCamera(mouse, camA);
  if (ray.intersectObjects(state.atlas.skin, false).length) { probeDrag = true; ctlA.enabled = false; slotA.setPointerCapture(e.pointerId); needScan = true; e.stopImmediatePropagation(); }
}, { capture: true });
slotA.addEventListener('pointermove', (e) => { see.x = e.clientX; see.y = e.clientY; see.in = true; see.dirty = true; if (!probeDrag) return; setMouse(e); needScan = true; });
slotA.addEventListener('pointerleave', () => { if (!probeDrag) see.in = false; });
// see-through spot around the mouse
const see = { x: 0, y: 0, in: false, dirty: false, hit: false, amt: 0, t: 0, ray: new THREE.Raycaster(), m: new THREE.Vector2() };
see.ray.firstHitOnly = true;
const ghostMat = makeGhostMaterial();
const seeRing = document.createElement('div'); seeRing.className = 'see-ring'; document.body.appendChild(seeRing);
function updateSee(dt) {
  const r = slotA.getBoundingClientRect(), pr = renderer.getPixelRatio();
  const R = Math.max(60, Math.min(120, r.height * 0.13)); // medium spot, scales with the view
  see.t += dt;
  if (see.dirty || see.t > 0.12) {
    see.dirty = false; see.t = 0; see.m.set((see.x - r.left) / r.width * 2 - 1, -(see.y - r.top) / r.height * 2 + 1);
    see.ray.setFromCamera(see.m, camA);
    // is there any body under the spot? (a few rays across it)
    see.hit = false;
    if (see.in) for (const [dx, dy] of [[0, 0], [0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]]) {
      see.m.set((see.x + dx * R - r.left) / r.width * 2 - 1, -(see.y + dy * R - r.top) / r.height * 2 + 1); see.ray.setFromCamera(see.m, camA);
      if (see.ray.intersectObjects(state.atlas.meshes, false).length) { see.hit = true; break; }
    }
  }
  const target = see.in && see.hit ? 1 : 0;
  see.amt += (target - see.amt) * Math.min(1, dt * 9);
  peel.uPeelOn.value = see.amt < 0.01 ? 0 : see.amt;
  peel.uPeelC.value.set(see.x * pr, (innerHeight - see.y) * pr); peel.uPeelR.value = R * pr;
  peel.uPeelT.value = 0.028;
  peel.uNF.value.set(camA.near, camA.far);
  seeRing.style.opacity = (see.amt * 0.9).toFixed(3);
  seeRing.style.width = seeRing.style.height = (2 * R) + 'px';
  seeRing.style.transform = `translate(${see.x - R}px, ${see.y - R}px)`;
}
const frontRT = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
frontRT.depthTexture = new THREE.DepthTexture(1, 1); frontRT.depthTexture.type = THREE.UnsignedIntType;
const frontMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.FrontSide });
function frontPass() {
  const r = slotA.getBoundingClientRect(), pr = renderer.getPixelRatio();
  const w = Math.max(1, Math.round(r.width * pr)), h = Math.max(1, Math.round(r.height * pr));
  if (frontRT.width !== w || frontRT.height !== h) frontRT.setSize(w, h);
  const pv = probe.visible; probe.visible = false; sceneA.overrideMaterial = frontMat;
  camA.aspect = r.width / r.height; camA.updateProjectionMatrix();
  renderer.setRenderTarget(frontRT); renderer.setScissorTest(false); renderer.clear(); renderer.render(sceneA, camA);
  renderer.setRenderTarget(null); renderer.setScissorTest(true);
  sceneA.overrideMaterial = null; probe.visible = pv;
  peel.uFront.value = frontRT.depthTexture; peel.uSlot.value.set(r.left * pr, (innerHeight - r.bottom) * pr, w, h);
}
function visibleChain(o) { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; }
const endDrag = () => { if (probeDrag) { probeDrag = false; ctlA.enabled = true; } };
slotA.addEventListener('pointerup', endDrag); slotA.addEventListener('pointercancel', endDrag);
slotA.addEventListener('wheel', (e) => { if (!probeDrag) return; e.preventDefault(); e.stopImmediatePropagation(); spin += e.deltaY * 0.004; refreshProbe(); }, { capture: true, passive: false });
const refreshProbe = () => { if (hover) placeProbe(hover.p, hover.n); };
$('#orient1').onclick = () => { turn = turn ? 0 : 1; refreshProbe(); };
document.querySelectorAll('#depth1 button').forEach(b => b.onclick = () => { document.querySelectorAll('#depth1 button').forEach(x => x.classList.toggle('on', x === b)); bm1.depth = +b.dataset.d; drawScale(); refreshProbe(); });
function drawScale() { const box = document.querySelector('.usbox'); box.style.aspectRatio = String(Math.max(0.62, Math.min(1.25, bm1.width / bm1.depth))); const el = $('#ds1'); const cm = bm1.depth * 100; let h = ''; for (let c = 1; c < cm; c++) h += `<span style="top:${c / cm * 100}%">${c}</span>`; el.innerHTML = h; }
drawScale();
document.querySelectorAll('#layers button').forEach(b => b.onclick = () => { b.classList.toggle('on'); const g = state.atlas && state.atlas.groups[b.dataset.sys]; if (g) g.visible = b.classList.contains('on'); });
const CLSCOL = { bone: '#eadfc8', muscle: '#c0473c', tendon: '#e9ddd0', artery: '#e0392f', vein: '#4d78d6', organ: '#c98070', fluid: '#e6c65a', bowel: '#e0a595', lung: '#e7a5b0', heart: '#b63228', cartilage: '#9fc2de' };

function updateProbe(fromRay) {
  if (!state.atlas) return;
  if (!fromRay) ray.setFromCamera(mouse, camA);
  const hits = ray.intersectObjects(state.atlas.skin, false);
  if (!hits.length) { if (!hover) return; placeProbe(hover.p, hover.n); return; } // keep the probe where it was
  const h = hits[0];
  const n = h.face.normal.clone().transformDirection(h.object.matrixWorld);
  if (n.dot(ray.ray.direction) > 0) n.negate();
  placeProbe(h.point.clone(), n);
}
function placeProbe(p, n) {
  const up = new THREE.Vector3(0, 1, 0);
  let a = up.clone().addScaledVector(n, -n.dot(up)); if (a.lengthSq() < 1e-4) a.set(1, 0, 0).addScaledVector(n, -n.x); a.normalize();
  if (turn) a = new THREE.Vector3().crossVectors(n, a).normalize();
  a.applyAxisAngle(n, spin);
  const h = { point: p };
  hover = { p: p.clone(), n, a };
  const z = new THREE.Vector3().crossVectors(a, n);
  probe.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, n, z));
  probe.position.copy(h.point);
  const { plane, edge } = probe.userData;
  plane.scale.set(bm1.width, bm1.depth, 1); plane.position.set(0, -bm1.depth / 2, 0);
  edge.scale.copy(plane.scale); edge.position.copy(plane.position);
  probe.visible = true;
  const under = bm1.scan(h.point, n, a);
  usTex.needsUpdate = true;
  $('#us-empty').style.display = 'none';
  $('#under1').innerHTML = under.length ? under.slice(0, 9).map(u => `<li><span style="color:var(--ink);font-family:var(--sans);font-size:14px"><i style="background:${CLSCOL[u.cls] || '#999'}"></i>${u.label}</span><span>${(u.depth * 1000).toFixed(0)} mm</span></li>`).join('') : '<li class="muted">Only skin and fat here</li>';
}

const DOTS = [-8, -6, -4, -2, 0, 2, 4, 6, 8];
// =============== ACT 2: self-scan ===============
// Left: the phone guide (x-ray body, amber target). Right: the toy Z-Anatomy thigh; as the wand
// sweeps toward the knee, the toy is cut away and the real tissue (Visible Human) appears in its place.
const T = { place: 3, land: 5, glideEnd: 35, end: 39 };
const sc = { t: 0, playing: true, path: [], started: false };
$('#play2').onclick = () => { if (!sc.playing && sc.t >= T.end) sc.t = 0; sc.playing = !sc.playing; $('#play2').textContent = sc.playing ? 'Pause' : 'Play'; };
$('#restart2').onclick = () => { sc.t = 0; sc.playing = true; $('#play2').textContent = 'Pause'; };
$('#scrub2').oninput = (e) => { sc.t = e.target.value / 1000 * T.end; sc.playing = false; $('#play2').textContent = 'Play'; };
const sm = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
function probeDot(t) { if (t < T.land) return -8; if (t > T.glideEnd) return 8; return -8 + 16 * (t - T.land) / (T.glideEnd - T.land); }

function startScan() {
  if (!sc.started) { sc.started = true; sc.t = 0; buildGuidePath(); }
  sc.playing = true; $('#play2').textContent = 'Pause';
  const vh = state.vh; reveal.anchor.add(vh.mesh); vh.mesh.updateMatrixWorld(true);
  setMorph(vh, () => 0); setShow(1, 1, 1);
}

// guide: probe path on the atlas thigh (front of the right thigh)
const PATELLA_TOP = 0.4647, X0 = -0.088;
function dotToY(d) { return PATELLA_TOP + 0.22 - d * 0.01; }
function frontPoint(y, dx = 0) {
  ray.set(new THREE.Vector3(X0 + dx, y, 0.6), new THREE.Vector3(0, 0, -1));
  const h = ray.intersectObjects(state.atlas.skin, false)[0];
  return h ? h.point.clone() : new THREE.Vector3(X0 + dx, y, 0.07);
}
function buildGuidePath() { sc.path = []; for (let d = -10; d <= 10.001; d += 0.5) sc.path.push({ d, p: frontPoint(dotToY(d)) }); }
function pathAt(d) { const P = sc.path; const f = (d + 10) / 0.5; const i = Math.max(0, Math.min(P.length - 2, Math.floor(f))); return P[i].p.clone().lerp(P[i + 1].p, Math.min(1, Math.max(0, f - i))); }

function setGuideLook(on) {
  const A = state.atlas; if (!A) return;
  const X = A.mats.xray.uniforms;
  if (on) { X.uColor.value.set(0xeef2f6); X.uAlpha.value = 0.9; X.uPower.value = 3.2; X.uBase.value = 0.012; }
  else { X.uColor.value.set(0xdfe7ee); X.uAlpha.value = 0.55; X.uPower.value = 2.2; X.uBase.value = 0.035; }
}
// visibility per render pass
function showLayers(which) {
  const G = state.atlas.groups;
  if (which === 'guide') { for (const k in G) G[k].visible = k === 'skin'; }
  else if (which === 'toy') { for (const k in G) G[k].visible = k === 'muscular' || k === 'skeletal' || k === 'cardiovascular'; }
  else document.querySelectorAll('#layers button').forEach(b => G[b.dataset.sys].visible = b.classList.contains('on'));
  // the right arm hangs beside the thigh: keep it out of the toy view
  if (!reveal.arm) { const c = new THREE.Vector3(); reveal.arm = state.atlas.meshes.filter(m => { m.userData.wbox.getCenter(c); return c.x < -0.175 && c.y > 0.5; }); }
  for (const m of reveal.arm) m.visible = which !== 'toy';
}

// ---- reveal set-up: place the Visible Human thigh inside the toy thigh ----
const reveal = { anchor: new THREE.Group(), ring: null, probe: null, planes: null, mats: [] };
reveal.anchor.matrixAutoUpdate = false; sceneA.add(reveal.anchor);
function alignVH() {
  const vh = state.vh, A = state.atlas;
  const fem = A.meshes.find(m => /^femur/i.test(m.userData.label) && /right/.test(m.userData.label));
  const centreAt = (y) => { const P = fem.geometry.attributes.position, v = new THREE.Vector3(), c = new THREE.Vector3(); let n = 0;
    for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(fem.matrixWorld); if (Math.abs(v.y - y) < 0.006) { c.add(v); n++; } }
    return n ? c.divideScalar(n) : new THREE.Vector3(-0.09, y, 0.0); };
  const d1 = -6, d2 = 6, c1 = centreAt(dotToY(d1)), c2 = centreAt(dotToY(d2));
  const hv = (d) => { const Z = vh.dotZ(d), dn = vh.donorAt(Z); return new THREE.Vector3(dn.cx, vh.skinAt(dn.cx, Z) - dn.femur - 13, Z).sub(vh.size.clone().multiplyScalar(0.5)); };
  const h1 = hv(d1), h2 = hv(d2);
  // which local X is lateral? the femur sits toward the lateral side of the thigh
  const k0 = Math.round(vh.dotZ(0) / vh.meta.dz_mm); let xs = 0, n = 0;
  for (let x = 0; x < vh.N; x++) if (vh.skin[k0 * vh.N + x] >= 0) { xs += x; n++; }
  const xc = (xs / n + 0.5) / vh.N * vh.W_mm; vh.latSign = vh.donorAt(vh.dotZ(0)).cx < xc ? -1 : 1;
  const eZ = c2.clone().sub(c1).normalize();
  const front = new THREE.Vector3(0, 0, 1); const eY = front.clone().addScaledVector(eZ, -front.dot(eZ)).normalize();
  const latW = new THREE.Vector3(-1, 0, 0); // the right thigh's lateral side
  const L = vh.latSign < 0 ? latW.clone().negate() : latW.clone();
  const eX = L.addScaledVector(eZ, -L.dot(eZ)).addScaledVector(eY, -L.dot(eY)).normalize();
  // scale by girth: toy skin width vs Visible Human width at mid-thigh
  const yM = dotToY(0), zM = (c1.z + c2.z) / 2; const rc = new THREE.Raycaster();
  rc.set(new THREE.Vector3(-0.5, yM, zM), new THREE.Vector3(1, 0, 0)); const hl = rc.intersectObjects(A.skin, false)[0];
  rc.set(new THREE.Vector3(-0.004, yM, zM), new THREE.Vector3(-1, 0, 0)); const hm = rc.intersectObjects(A.skin, false)[0];
  let xmin = 1e9, xmax = -1e9; for (let x = 0; x < vh.N; x++) if (vh.skin[k0 * vh.N + x] >= 0) { xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); }
  const wVH = (xmax - xmin + 1) / vh.N * vh.W_mm;
  const s = hl && hm ? Math.abs(hm.point.x - hl.point.x) / wVH : c2.distanceTo(c1) / h2.distanceTo(h1);
  reveal.scale = s;
  const M = new THREE.Matrix4().makeBasis(eX.clone().multiplyScalar(s), eY.clone().multiplyScalar(s), eZ.clone().multiplyScalar(s));
  const t = c1.clone().sub(h1.clone().applyMatrix4(M));
  M.setPosition(t);
  reveal.anchor.matrix.copy(M); reveal.anchor.matrixWorldNeedsUpdate = true; reveal.anchor.updateMatrixWorld(true);
  reveal.eZ = eZ; reveal.eY = eY; reveal.eX = eX;
  // the toy is clipped where it has been scanned (right thigh only)
  reveal.planes = [new THREE.Plane(eZ.clone(), 0), new THREE.Plane(eZ.clone().negate(), 0), new THREE.Plane(new THREE.Vector3(1, 0, 0), 0.012)];
  const mats = new Set(); for (const m of A.meshes) if (m.userData.cls !== 'skin') mats.add(m.material);
  reveal.mats = [...mats]; for (const m of reveal.mats) { m.clippingPlanes = reveal.planes; m.clipIntersection = true; m.needsUpdate = true; }
  // sweep ring
  const ringG = new THREE.Group();
  const torus = new THREE.Mesh(new THREE.TorusGeometry(1, 0.012, 10, 96), new THREE.MeshBasicMaterial({ color: 0xffb547, transparent: true, opacity: 0.95, toneMapped: false }));
  const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({ color: 0xffb547, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
  ringG.add(torus, disc); ringG.scale.setScalar(0.085); ringG.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), eZ);
  reveal.ring = ringG; sceneA.add(ringG);
  reveal.probe = makeProbe(); reveal.probe.userData.plane.visible = false; reveal.probe.userData.edge.visible = false; sceneA.add(reveal.probe);
  reveal.ring.visible = reveal.probe.visible = false;
}
const vhWorld = (X, Y, Z) => state.vh.mesh.localToWorld(new THREE.Vector3(X / state.vh.size.x - .5, Y / state.vh.size.y - .5, Z / state.vh.size.z - .5));
function setShow(f, m, b) { const all = f && m && b; if (!all) ensureMask(state.vh); state.vh.mat.uniforms.uSM.value = all ? 0 : m ? 1 : 2; }

function updateScan(dt) {
  const vh = state.vh;
  if (sc.playing) { sc.t += dt; if (sc.t >= T.end) { sc.t = T.end; sc.playing = false; $('#play2').textContent = 'Replay'; } }
  const t = sc.t; $('#scrub2').value = t / T.end * 1000;
  const pd = probeDot(t);
  const frac = t < T.land ? 0 : Math.min(1, (t - T.land) / (T.glideEnd - T.land));
  $('#ph-pct').textContent = Math.round(frac * 100) + '%';
  $('#ph-track').style.width = frac * 100 + '%'; $('#ph-bar').style.width = (t < T.land ? 8 : t < T.glideEnd ? 50 : 100) + '%';
  const pill = $('#ph-pill span'), tip = $('#ph-tip'), sub = $('#ph-sub');
  if (t < T.land) { pill.textContent = 'Place the wand on the spot'; tip.textContent = 'Rest the wand on the glowing spot.'; sub.innerHTML = '<i></i>LIVE · STEP 1 OF 2'; }
  else if (t < T.glideEnd) { pill.textContent = 'Follow the target'; tip.textContent = 'Glide slowly toward the knee. Keep the wand flat.'; sub.innerHTML = '<i></i>LIVE · STEP 2 OF 2'; }
  else { pill.textContent = 'Done'; tip.textContent = 'Gabe’s thigh is updated.'; sub.innerHTML = '<i></i>COMPLETE'; }
  const phase = t < T.land ? 0 : t < T.glideEnd ? 1 : 2;
  $('#tw-eye').textContent = ['Generic anatomy', 'Scanning', 'From Clarius scans'][phase];
  $('#tw-title').textContent = ['Before the scan', 'Revealing Gabe’s tissue', 'Gabe’s right thigh'][phase];
  $('#go3').disabled = t < T.glideEnd;
  // reveal range in Visible Human mm: from the top of the volume to just behind the wand
  const zEnd = t < T.land ? -1 : t >= T.glideEnd ? vh.dotZ(8) + (vh.dotZ(10.5) - vh.dotZ(8)) * sm((t - T.glideEnd) / 2) : vh.dotZ(pd);
  reveal.zEnd = zEnd;
  const u = vh.mat.uniforms; u.uMode.value = 5;
  u.uP1.value.set(0, 1, 0, vh.femurY); u.uP2.value.set(vh.latSign < 0 ? -1 : 1, 0, 0, vh.latSign < 0 ? -vh.cx0 : vh.cx0);
  u.uSlab.value.set(0, Math.max(0.01, zEnd));
  vh.mesh.visible = zEnd > 0;
  const pS = vhWorld(vh.cx0, vh.femurY, Math.max(0, zEnd)), p0 = vhWorld(vh.cx0, vh.femurY, 0);
  const E = reveal.eZ; reveal.planes[0].set(E, -E.dot(pS)); reveal.planes[1].set(E.clone().negate(), E.dot(p0));
  if (zEnd <= 0) reveal.planes[0].set(E, -E.dot(p0) + 1e-4);
  const sweeping = t >= T.land && t < T.glideEnd + 0.5;
  reveal.ring.visible = sweeping; reveal.ring.position.copy(pS);
  reveal.probe.visible = t >= T.place && t < T.glideEnd + 1;
  const zP = vh.dotZ(t < T.land ? -8 : pd), skinW = vhWorld(vh.cx0, vh.skinAt(vh.cx0, zP) + 1, zP);
  const lift = t < T.land ? (1 - sm((t - T.place) / (T.land - T.place))) * 0.08 : 0;
  reveal.probe.position.copy(skinW).addScaledVector(reveal.eY, lift);
  reveal.probe.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(reveal.eZ, reveal.eY, new THREE.Vector3().crossVectors(reveal.eZ, reveal.eY)));
  if (sc.path.length) { const c = pathAt(0); camG.position.set(c.x - 0.012, c.y + 0.03, c.z + 1.3); camG.up.set(0, 1, 0); camG.lookAt(c.x - 0.012, c.y + 0.03, c.z - 0.08); }
}

// labels on the real tissue: positions from the tissue image, numbers from Gabe's scans
function tissueLabels(vh) {
  const H = vh.meta.his, Z = vh.dotZ(0), dn = vh.donorAt(Z), cx = vh.cx0, S = vh.skinAt(cx, Z);
  return [
    { name: 'Skin and fat', val: `${H.sheet.toFixed(0)} mm`, p: [cx, S - Math.max(2, dn.sheet * 0.5), Z] },
    { name: 'Rectus femoris', val: `edge ${H.band['0'].toFixed(1)} mm deep`, p: [cx, S - (dn.sheet + dn.rect) / 2, Z] },
    { name: 'Vastus intermedius', val: '', p: [cx, S - (dn.rect + dn.femur) / 2, Z] },
    { name: 'Femur', val: `${H.femur['0'].toFixed(1)} mm deep`, p: [cx, S - dn.femur - 4, Z] },
  ];
}
function drawLabels(svg, cam, rect, alpha, side = 1) {
  if (alpha <= 0.01) { svg.innerHTML = ''; return; }
  const vh = state.vh; let h = ''; const used = [];
  for (const L of tissueLabels(vh)) {
    const w = vh.mesh.localToWorld(new THREE.Vector3(L.p[0] / vh.size.x - .5, L.p[1] / vh.size.y - .5, L.p[2] / vh.size.z - .5));
    const p = project(cam, rect, w); if (p[2] > 1) continue;
    let ly = p[1]; for (const u of used) if (Math.abs(u - ly) < 34) ly = u + 34; used.push(ly);
    const lx = side > 0 ? Math.min(rect.width - 190, p[0] + 90) : Math.max(10, p[0] - 260);
    const tx = side > 0 ? lx + 8 : lx + 170;
    h += `<g opacity="${alpha}"><circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="#FFB547" stroke="#0E1013" stroke-width="1.5"/>
      <path d="M${p[0]} ${p[1]} L${side > 0 ? lx : lx + 176} ${ly}" stroke="#FFB547" stroke-width="1" fill="none" opacity=".8"/>
      <text class="lb" x="${tx}" y="${ly - 2}" text-anchor="${side > 0 ? 'start' : 'end'}">${L.name}</text>${L.val ? `<text class="lv" x="${tx}" y="${ly + 13}" text-anchor="${side > 0 ? 'start' : 'end'}">${L.val}</text>` : ''}</g>`;
  }
  svg.innerHTML = h;
}
function project(cam, rect, v) { const p = v.clone().project(cam); return [(p.x + 1) / 2 * rect.width, (1 - p.y) / 2 * rect.height, p.z]; }

function drawGuideOverlay(rect) {
  const svg = $('#ovg'); const t = sc.t, pd = probeDot(t);
  const P = (v) => project(camG, rect, v);
  let h = '';
  if (t >= T.land) { const pts = []; for (let d = -8; d <= pd + 0.01; d += 0.25) pts.push(P(pathAt(d))); if (pts.length > 1) h += `<polyline points="${pts.map(p => p[0] + ',' + p[1]).join(' ')}" fill="none" stroke="#FFB547" stroke-width="26" stroke-linecap="round" opacity=".14"/><polyline points="${pts.map(p => p[0] + ',' + p[1]).join(' ')}" fill="none" stroke="#FFB547" stroke-width="2" stroke-linecap="round" opacity=".55"/>`; }
  const td = t < T.land ? -8 : Math.min(8, pd + 1.4);
  const tc = P(pathAt(td)); const tz = P(pathAt(td + 1.6)), tw = P(pathAt(td).add(new THREE.Vector3(0.028, 0, 0)));
  const ry = Math.abs(tz[1] - tc[1]) || 20, rx = Math.abs(tw[0] - tc[0]) || 14;
  if (t < T.glideEnd) h += `<defs><radialGradient id="glw"><stop offset="0" stop-color="#ff6a3d" stop-opacity=".95"/><stop offset=".55" stop-color="#c2311d" stop-opacity=".55"/><stop offset="1" stop-color="#c2311d" stop-opacity="0"/></radialGradient></defs>
    <ellipse cx="${tc[0]}" cy="${tc[1]}" rx="${rx * 0.75}" ry="${ry * 0.8}" fill="url(#glw)" opacity="${0.55 + 0.25 * Math.sin(t * 4)}"/>
    <ellipse cx="${tc[0]}" cy="${tc[1]}" rx="${rx}" ry="${ry}" fill="none" stroke="#FFB547" stroke-width="1.4" stroke-dasharray="3 4"/>`;
  let pp; if (t < T.place) { const s = t / T.place; const off = P(pathAt(-8)); pp = [off[0] + (1 - s) * 70, off[1] + (1 - s) * 90]; } else if (t < T.land) { pp = P(pathAt(-8)); } else pp = P(pathAt(pd));
  h += `<circle cx="${pp[0]}" cy="${pp[1]}" r="11" fill="rgba(255,255,255,.12)" stroke="#fff" stroke-width="2"/><circle cx="${pp[0]}" cy="${pp[1]}" r="3.5" fill="#fff"/>`;
  svg.innerHTML = h;
}

// =============== ACT 3: explore ===============
let cut3 = 'sag';
function setVolumeCut(mode, sliceZ) {
  const vh = state.vh, u = vh.mat.uniforms, cx = vh.cx0;
  setShow(1, 1, 1); u.uSlab.value.set(-1e9, 1e9);
  if (mode === 'sag') { u.uMode.value = 3; u.uP1.value.set(-1, 0, 0, -cx); }
  else if (mode === 'quarter') { u.uMode.value = 1; u.uP1.value.set(0, 1, 0, vh.femurY); u.uP2.value.set(-1, 0, 0, -cx); }
  else if (mode === 'slice') { u.uMode.value = 2; const z = sliceZ ?? vh.L_mm * 0.42; u.uSlab.value.set(z - 6, z + 6); }
  else if (mode === 'muscle') { u.uMode.value = 2; u.uSlab.value.set(-1e9, vh.L_mm * 0.72); setShow(0, 1, 1); }
  else if (mode === 'bone') { u.uMode.value = 2; u.uSlab.value.set(-1e9, vh.L_mm * 0.57); setShow(0, 0, 1); }
  else u.uMode.value = 0;
}
document.querySelectorAll('#cut3 button').forEach(b => b.onclick = () => { const was = cut3; cut3 = b.dataset.c; document.querySelectorAll('#cut3 button').forEach(x => x.classList.toggle('on', x === b)); $('#slz3').hidden = cut3 !== 'slice'; setVolumeCut(cut3, $('#slicez').value / 1000 * state.vh.L_mm); if ((was === 'slice') !== (cut3 === 'slice')) frameExplore(); });
$('#slicez').oninput = (e) => { setVolumeCut('slice', e.target.value / 1000 * state.vh.L_mm); frameExplore(true); };
// camera framing: whole thigh, or close on the slice
function frameExplore(keepDir) {
  const vh = state.vh;
  if (cut3 === 'slice') {
    const z = $('#slicez').value / 1000 * vh.L_mm, c = vh.localToWorld(vh.cx0, vh.W_mm * 0.5, z);
    const off = keepDir ? camX.position.clone().sub(ctlX.target) : new THREE.Vector3(-150, 330, 400);
    ctlX.target.copy(c); camX.position.copy(c).add(off); ctlX.update(); return;
  }
  const c = vh.localToWorld(vh.cx0, vh.W_mm * 0.5, vh.L_mm * 0.47);
  ctlX.target.copy(c); camX.position.copy(c).add(new THREE.Vector3(-700, 190, 540)); camX.up.set(0, 1, 0); ctlX.update();
}
function enterExplore() {
  const vh = state.vh; vh.holder.add(vh.mesh); vh.mesh.visible = true; vh.holder.updateMatrixWorld(true);
  setMorph(vh, () => 0); setVolumeCut(cut3, $('#slicez').value / 1000 * vh.L_mm); frameExplore();
}

// =============== loop ===============
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  renderer.setScissor(0, 0, innerWidth, innerHeight); renderer.setViewport(0, 0, innerWidth, innerHeight); renderer.clear();
  renderer.localClippingEnabled = false;
  if (state.act !== 1 && see.amt) { peel.uPeelOn.value = 0; see.amt = 0; see.in = false; seeRing.style.opacity = 0; }
  if (state.act === 1 && state.atlas) {
    ctlA.update();
    if (needScan && now - lastScan > 45) { needScan = false; lastScan = now; updateProbe(); }
    updateSee(dt);
    if (peel.uPeelOn.value > 0) frontPass();
    renderSlot($('#slot-atlas'), sceneA, camA);
    if (peel.uPeelOn.value > 0) { // the lifted layers, drawn again as a faint x-ray ghost
      const pv = probe.visible; probe.visible = false; sceneA.overrideMaterial = ghostMat; renderer.autoClear = false;
      renderSlot($('#slot-atlas'), sceneA, camA);
      sceneA.overrideMaterial = null; renderer.autoClear = true; probe.visible = pv;
    }
  } else if (state.act === 2 && state.vh && state.atlas) {
    updateScan(dt);
    // phone guide: x-ray skin only
    probe.visible = false; showLayers('guide'); setGuideLook(true); const vm = state.vh.mesh.visible; state.vh.mesh.visible = false;
    const rv = reveal.ring.visible, pv = reveal.probe.visible; reveal.ring.visible = reveal.probe.visible = false;
    const rg = renderSlot($('#slot-guide'), sceneA, camG); if (rg) drawGuideOverlay(rg);
    // twin: toy anatomy + revealed real tissue
    showLayers('toy'); state.vh.mesh.visible = vm; reveal.ring.visible = rv; reveal.probe.visible = pv;
    renderer.localClippingEnabled = true;
    const tgt = vhWorld(state.vh.cx0, state.vh.femurY + 6, state.vh.dotZ(1.5));
    const drift = Math.sin(sc.t * 0.18) * 0.12;
    const dir = reveal.eY.clone().multiplyScalar(0.95).add(new THREE.Vector3(-0.5 - drift, 0.16, 0)).normalize();
    const rr = $('#slot-twin').getBoundingClientRect(); const asp = rr.width / Math.max(1, rr.height);
    const half = Math.tan(24 / 2 * Math.PI / 180); camT.fov = 24;
    const dist = Math.max(0.40 / 2 / half, 0.5 / 2 / half / asp);
    camT.position.copy(tgt).addScaledVector(dir, dist); camT.up.set(0, 1, 0); camT.lookAt(tgt);
    const r = renderSlot($('#slot-twin'), sceneA, camT);
    renderer.localClippingEnabled = false;
    if (r) drawLabels($('#ov2'), camT, r, sm((reveal.zEnd - state.vh.dotZ(1.5)) / 25), 1);
  } else if (state.act === 3 && state.vh) {
    ctlX.update();
    const r = renderSlot($('#slot-explore'), sceneV, camX);
    if (r) { if ($('#pins3').checked && (cut3 === 'sag' || cut3 === 'quarter')) drawLabels($('#ov3'), camX, r, 1, 1); else $('#ov3').innerHTML = ''; }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// =============== load ===============
(async () => {
  const msg = $('#load1-msg');
  try {
    const atlas = await loadAtlas('assets/', f => msg.textContent = 'anatomy · ' + Math.round(f * 100) + '%');
    state.atlas = atlas; sceneA.add(atlas.root); bm1.atlas = atlas;
    document.querySelectorAll('#layers button').forEach(b => atlas.groups[b.dataset.sys].visible = b.classList.contains('on'));
    $('#load1').classList.add('done');
    // start with the probe resting on the front of the right thigh
    ray.set(new THREE.Vector3(-0.09, 0.66, 0.6), new THREE.Vector3(0, 0, -1)); updateProbe(true);
    msg.textContent = 'thigh tissue';
  } catch (e) { msg.textContent = 'Could not load the anatomy: ' + e.message; console.error(e); }
  try {
    const vh = await loadVH('assets/');
    const holder = makeVolumeMesh(vh); sceneV.add(holder); holder.updateMatrixWorld(true);
    // sagittal plane through the femur, averaged over the scanned region; femur centre depth for the quarter cut
    let s = 0, n = 0, fy = 0; for (const d of DOTS) { const Z = vh.dotZ(d), dn = vh.donorAt(Z); s += dn.cx; fy += vh.skinAt(dn.cx, Z) - dn.femur - 14; n++; }
    vh.cx0 = s / n; vh.femurY = fy / n;
    state.vh = vh; window.__vh = vh;
    if (state.atlas) alignVH();
  } catch (e) { console.error(e); }
  window.ready = true;
})();
window.__state = state; window.__sc = sc; window.__camX = camX; window.goAct = goAct;
window.__probeAt = (x, y) => { mouse.set(x, y); needScan = true; };
