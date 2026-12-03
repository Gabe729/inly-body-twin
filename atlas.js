// Act 1: the body atlas. A detailed generic anatomy (Z-Anatomy + BodyParts3D skin) and a probe that follows the mouse;
// the B-mode image is predicted from the anatomy under the probe.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { synthBMode } from './bmode.js';
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export const SYSTEMS = ['skin', 'muscular', 'skeletal', 'cardiovascular', 'visceral'];

function classify(sys, name) {
  const n = name.toLowerCase();
  if (sys === 'skin') return 'skin';
  if (sys === 'skeletal') return /cartilage|disc|meniscus/.test(n) ? 'cartilage' : 'bone';
  if (sys === 'cardiovascular') { if (/heart|ventric|atri|myocard/.test(n)) return 'heart'; return /vein|venous|sinus/.test(n) ? 'vein' : 'artery'; }
  if (sys === 'muscular') { if (/tendon|aponeuros|ligament|retinacul/.test(n)) return 'tendon'; if (/fascia|sheath|septum|tract/.test(n)) return 'fascia'; return 'muscle'; }
  if (sys === 'visceral') {
    if (/lung|bronch|trachea|lobe of (left|right) lung/.test(n)) return 'lung';
    if (/bladder|gallbladder/.test(n)) return 'fluid';
    if (/stomach|intestin|colon|duoden|jejun|ileum|caecum|cecum|rectum|appendix|sigmoid|oesoph|esoph/.test(n)) return 'bowel';
    return 'organ';
  }
  return 'muscle';
}
const PRIORITY = { bone: 9, fluid: 8, artery: 8, vein: 8, lung: 7, bowel: 7, heart: 6, organ: 5, cartilage: 5, tendon: 4, muscle: 3, fascia: 2, skin: 1 };

export async function loadAtlas(base, onProgress) {
  const loader = new GLTFLoader();
  const root = new THREE.Group(); root.name = 'atlas';
  const meshes = []; const groups = {};
  let done = 0;
  const mats = makeMaterials();
  await Promise.all(SYSTEMS.map(async sys => {
    // meshes ship as base64 text (.glb is not a served type for the artifact host)
    const txt = await (await fetch(base + sys + '.glb.b64.txt')).text();
    const bin = atob(txt.trim()); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const g = await new Promise((res, rej) => loader.parse(u8.buffer, '', res, rej));
    const grp = g.scene; grp.name = sys; groups[sys] = grp;
    grp.updateMatrixWorld(true);
    grp.traverse(o => {
      if (!o.isMesh) return;
      let name = (o.userData && o.userData.za_name) || (o.parent && o.parent.userData && o.parent.userData.za_name) || o.name;
      const cls = classify(sys, name || '');
      o.userData.cls = cls; o.userData.sys = sys; o.userData.label = (name || '').replace(/\.(r|l)$/, (m, s) => s === 'r' ? ' (right)' : ' (left)').replace(/_/g, ' ');
      o.material = mats.pick(cls, o.material);
      o.geometry.computeBoundsTree();
      o.geometry.computeBoundingBox();
      meshes.push(o);
    });
    root.add(grp);
    done++; onProgress && onProgress(done / SYSTEMS.length);
  }));
  root.updateMatrixWorld(true);
  for (const m of meshes) { m.userData.wbox = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld); }
  const skin = meshes.filter(m => m.userData.cls === 'skin');
  return { root, meshes, groups, skin, mats };
}

// See-through spot: around the mouse, the first few cm of tissue under the cursor are lifted away (drawn again as a faint ghost)
export const peel = { uPeelC: { value: new THREE.Vector2() }, uPeelR: { value: 150 }, uPeelT: { value: 0.03 }, uPeelOn: { value: 0 }, uFront: { value: null }, uSlot: { value: new THREE.Vector4(0, 0, 1, 1) }, uNF: { value: new THREE.Vector2(0.01, 20) } };
// front: depth of the first surface at this pixel (a depth pre-pass), so the top layer is lifted everywhere in the spot
const PEEL_GLSL = `uniform vec2 uPeelC; uniform float uPeelR, uPeelT, uPeelOn; uniform sampler2D uFront; uniform vec4 uSlot; uniform vec2 uNF;
float peelAmt(float vz){ if (uPeelOn < .01) return 0.; float pr = length(gl_FragCoord.xy - uPeelC) / uPeelR; if (pr >= 1.) return 0.;
  float d = texture2D(uFront, (gl_FragCoord.xy - uSlot.xy) / uSlot.zw).r; if (d >= 1.) return 0.;
  float front = uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x));
  float lim = front + 0.0015 + uPeelT * sqrt(max(0., 1. - pr*pr)) * uPeelOn; return vz < lim ? 1. : 0.; }`;
function addPeel(mat) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, peel);
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', PEEL_GLSL + '\nvoid main() {\n if (peelAmt(vViewPosition.z) > .5) discard;');
  };
  mat.customProgramCacheKey = () => 'peel';
  return mat;
}
export function makeGhostMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...peel, uColor: { value: new THREE.Color(0xe8eef5) } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying float vZ; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vZ = -mv.z; gl_Position = projectionMatrix*mv; }`,
    fragmentShader: PEEL_GLSL + `\nuniform vec3 uColor; varying vec3 vN; varying vec3 vV; varying float vZ;
      void main(){ if (peelAmt(vZ) < .5) discard; float pr = length(gl_FragCoord.xy - uPeelC) / uPeelR;
        float f = pow(1.-abs(dot(normalize(vN), normalize(vV))), 2.4); float edge = 1. - smoothstep(.75, 1., pr);
        gl_FragColor = vec4(uColor, (.025 + f*.5) * edge * uPeelOn); }`,
    transparent: true, depthWrite: false, side: THREE.FrontSide, blending: THREE.AdditiveBlending });
}

function makeMaterials() {
  const xray = new THREE.ShaderMaterial({
    uniforms: { ...peel, uColor: { value: new THREE.Color(0xdfe7ee) }, uPower: { value: 2.2 }, uAlpha: { value: 0.55 }, uBase: { value: 0.035 } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying float vZ; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vZ = -mv.z; gl_Position = projectionMatrix*mv; }`,
    fragmentShader: PEEL_GLSL + `\nuniform vec3 uColor; uniform float uPower, uAlpha, uBase; varying vec3 vN; varying vec3 vV; varying float vZ;
      void main(){ if (peelAmt(vZ) > .5) discard; float f = pow(1.-abs(dot(normalize(vN), normalize(vV))), uPower); gl_FragColor = vec4(uColor, uBase + f*uAlpha); }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
  const P = (o) => addPeel(new THREE.MeshPhysicalMaterial(o));
  const m = {
    skin: xray,
    muscle: P({ color: 0x9a2f27, roughness: 0.48, clearcoat: 0.35, clearcoatRoughness: 0.35, sheen: 0.6, sheenColor: new THREE.Color(0xff9a8a), sheenRoughness: 0.5 }),
    tendon: P({ color: 0xe9ddd0, roughness: 0.35, clearcoat: 0.5, sheen: 0.4 }),
    fascia: P({ color: 0xd8d0c8, roughness: 0.4, transparent: true, opacity: 0.35, depthWrite: false }),
    bone: P({ color: 0xeadfc8, roughness: 0.55, clearcoat: 0.15 }),
    cartilage: P({ color: 0xc9d9e6, roughness: 0.25, clearcoat: 0.6, transmission: 0 }),
    artery: P({ color: 0xc8261e, roughness: 0.3, clearcoat: 0.7 }),
    vein: P({ color: 0x3156b0, roughness: 0.3, clearcoat: 0.7 }),
    heart: P({ color: 0xa3281f, roughness: 0.4, clearcoat: 0.5 }),
    organ: P({ color: 0xb8655a, roughness: 0.45, clearcoat: 0.4 }),
    fluid: P({ color: 0xd8b84a, roughness: 0.3, clearcoat: 0.6 }),
    bowel: P({ color: 0xd99a8a, roughness: 0.45, clearcoat: 0.4 }),
    lung: P({ color: 0xd99aa4, roughness: 0.5, clearcoat: 0.2, transparent: true, opacity: 0.85 }),
  };
  return { xray, m, pick(cls, orig) {
    if (cls === 'organ' && orig && orig.color) { const c = P({ color: orig.color.clone().lerp(new THREE.Color(0xb8655a), 0.3), roughness: 0.45, clearcoat: 0.4 }); return c; }
    return m[cls] || m.muscle; } };
}

// ---------- probe ----------
export function makeProbe() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new RoundedBoxGeometry(0.056, 0.07, 0.022, 6, 0.009),
    new THREE.MeshPhysicalMaterial({ color: 0x1b1d21, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.15 }));
  body.position.y = 0.04; g.add(body);
  const face = new THREE.Mesh(new RoundedBoxGeometry(0.052, 0.018, 0.006, 4, 0.003), new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.6 }));
  face.position.y = 0.003; face.rotation.x = Math.PI / 2; g.add(face);
  const led = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.0015, 0.0015), new THREE.MeshBasicMaterial({ color: 0xffb547 }));
  led.position.set(0, 0.06, 0.0115); g.add(led);
  // the image plane, drawn into the body
  const planeMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), planeMat);
  plane.renderOrder = 10; g.add(plane);
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xffb547, transparent: true, opacity: 0.9, depthTest: false });
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)), edgeMat); edge.renderOrder = 11; g.add(edge);
  g.userData = { plane, edge, planeMat };
  return g;
}

// ---------- B-mode from meshes ----------
const _ray = new THREE.Raycaster(); _ray.firstHitOnly = false;

export class MeshBMode {
  constructor(atlas, canvas) {
    this.atlas = atlas; this.canvas = canvas; this.NL = 160; this.ND = 300;
    this.ctx = canvas.getContext('2d'); canvas.width = this.NL; canvas.height = this.ND;
    this.img = this.ctx.createImageData(this.NL, this.ND);
    this.width = 0.05; this.depth = 0.08;
  }
  // origin (world, on skin), n (outward normal), a (long axis, unit, tangent)
  scan(origin, n, a) {
    const { NL, ND, width, depth } = this;
    const inward = n.clone().negate();
    // candidate meshes: those whose box meets the image slab
    const slab = new THREE.Box3();
    for (const s of [-1, 1]) for (const d of [0, 1]) slab.expandByPoint(origin.clone().addScaledVector(a, s * width / 2).addScaledVector(inward, d * depth).addScaledVector(n, 0.01));
    slab.expandByScalar(0.004);
    const cand = this.atlas.meshes.filter(m => m.userData.wbox.intersectsBox(slab));
    const lines = []; let centre = [];
    for (let i = 0; i < NL; i++) {
      const s = (i + 0.5) / NL - 0.5;
      const o = origin.clone().addScaledVector(a, s * width).addScaledVector(n, 0.012);
      _ray.set(o, inward); _ray.far = depth + 0.02; _ray.near = 0;
      const hits = _ray.intersectObjects(cand, false);
      const ev = [];
      for (const h of hits) {
        const fn = h.face.normal.clone().transformDirection(h.object.matrixWorld);
        ev.push({ d: h.distance - 0.012, enter: fn.dot(inward) < 0, m: h.object });
      }
      ev.sort((p, q) => p.d - q.d);
      lines.push(ev);
      if (i === NL >> 1) centre = ev;
    }
    this.render(lines, origin, inward, a);
    // names under the centre line
    const seen = new Map();
    for (const e of centre) if (e.enter && e.d > -0.005 && e.d < depth && !seen.has(e.m.userData.label) && e.m.userData.cls !== 'skin' && e.m.userData.cls !== 'fascia')
      seen.set(e.m.userData.label, { d: Math.max(0, e.d), cls: e.m.userData.cls });
    return [...seen.entries()].map(([label, v]) => ({ label, depth: v.d, cls: v.cls }));
  }
  render(lines, origin, inward, a) {
    // Segments along each ray -> per-column tissue lists (boundaries interpolated between rays) -> scanner-style synthesis (bmode.js)
    const { NL, depth, width } = this;
    const W = Math.min(300, Math.round(560 * width / depth)), H = Math.min(560, Math.round(W * depth / width));
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; this.img = this.ctx.createImageData(W, H); }
    const segs = lines.map(ev => raySegments(ev, depth).map(s => [s[0] * 1000, s[1] * 1000, s[2], s[3] ? s[3].id : 0]));
    const cols = [];
    for (let x = 0; x < W; x++) {
      const f = (x + 0.5) / W * NL - 0.5, i0 = Math.max(0, Math.min(NL - 1, Math.floor(f))), i1 = Math.min(NL - 1, i0 + 1), t = Math.max(0, Math.min(1, f - i0));
      const A = segs[i0], B = segs[i1];
      let same = A.length === B.length; if (same) for (let k = 0; k < A.length; k++) if (A[k][2] !== B[k][2]) { same = false; break; }
      cols.push(same ? A.map((s, k) => [s[0] * (1 - t) + B[k][0] * t, s[1] * (1 - t) + B[k][1] * t, s[2], s[3]]) : (t < 0.5 ? A : B));
    }
    const fib = Math.min(1, Math.abs(a.y) * 1.15); // 1 = probe along the limb (long axis)
    const g = synthBMode(cols, { W, H, depthMM: depth * 1000, widthMM: width * 1000, u0: origin.dot(a) * 1000, w0: origin.dot(inward) * 1000, fib });
    const px = this.img.data;
    for (let i = 0; i < W * H; i++) { const v = g[i]; px[i * 4] = v; px[i * 4 + 1] = v; px[i * 4 + 2] = v; px[i * 4 + 3] = 255; }
    this.ctx.putImageData(this.img, 0, 0);
  }
}
function raySegments(ev, depth) {
  // walk enter/exit events; top tissue by priority; merge equal neighbours (same mesh)
  const inside = new Map(); const out = []; let k = 0;
  while (k < ev.length && ev[k].d < 0) { tog(inside, ev[k]); k++; }
  const top = () => { let t = 'fat', pr = 0, m = null; for (const [mm, cnt] of inside) if (cnt > 0) { const c = mm.userData.cls; const p = PRIORITY[c] || 0; if (p > pr) { pr = p; t = c; m = mm; } }
    if (t === 'skin' || t === 'fascia') t = 'fat'; return [t, m]; };
  let [c, m] = top(); let d0 = 0;
  for (; k < ev.length && ev[k].d < depth; k++) {
    tog(inside, ev[k]); const [c2, m2] = top();
    if (c2 !== c || m2 !== m) { out.push([d0, ev[k].d, c, m]); d0 = ev[k].d; c = c2; m = m2; }
  }
  out.push([d0, depth + 1, c, m]);
  return out;
}
function tog(inside, e) { const c = inside.get(e.m) || 0; inside.set(e.m, e.enter ? c + 1 : Math.max(0, c - 1)); }
