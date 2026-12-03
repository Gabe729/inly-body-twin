// B-mode synthesis in the way a scanner forms the image:
// a field of random sub-resolution scatterers (strength set by the tissue) plus coherent
// specular reflectors at tissue boundaries, convolved with the beam's point-spread function
// (axial pulse x lateral beam that widens away from the focus), then envelope-detected,
// attenuated, log-compressed and lightly smoothed. Scatterers are fixed to the body, so the
// speckle slides with the probe and changes when the probe turns, like real speckle.
//
// cols: one entry per image column, each a list of segments [d0_mm, d1_mm, cls, id]
// o: { W, H, depthMM, widthMM, u0, w0 (world mm of the probe centre along the image axes), fib (0 short axis .. 1 long axis) }
// returns Uint8ClampedArray W*H grey values
export function synthBMode(cols, o) {
  const { W, H, depthMM, widthMM, u0, w0 } = o;
  const fib = o.fib ?? 1;
  const N = W * H;
  const R = new Float32Array(N), C = new Float32Array(N), G = new Float32Array(N); // backscatter, coherent echo, transmitted energy
  const pa = depthMM / H, pl = widthMM / W; // mm per pixel, axial and lateral
  const Ls = 0.9 + 11 * fib; // streak length (mm) of the perimysium
  for (let x = 0; x < W; x++) {
    const sg = cols[x]; let k = 0;
    const u = u0 + ((x + 0.5) / W - 0.5) * widthMM;
    let trans = 1, enh = 1, boneBelow = false, gasBelow = false, gasD = 0;
    // coherent echoes at every boundary in view
    for (let q = 1; q < sg.length; q++) {
      const db = sg[q][0]; if (db < 0 || db >= depthMM) continue;
      const A = edgeAmp(sg[q - 1][2], sg[q][2], sg[q - 1][3], sg[q][3]); if (!A) continue;
      const along = 0.7 + 0.6 * vnoise(u / 7 + q * 5.1, 3.7 + q);
      addLine(C, x, W, H, db / pa, A * along);
      if (sg[q][2] === 'bone') addLine(C, x, W, H, db / pa + 0.35 / pa, A * along * 0.35); // cortex has thickness
      else if (A >= 1) { const a2 = 0.5 + 0.5 * vnoise(u / 4 + q, 9.1); addLine(C, x, W, H, (db + 0.55) / pa, A * along * a2 * 0.7); addLine(C, x, W, H, (db - 0.45) / pa, A * along * (1 - a2) * 0.5); } // fascia is a layered sheet
      if (sg[q][2] === 'lung' || sg[q][2] === 'bowel') { // reverberation of the gas line (A-lines)
        for (let r = 2; r <= 5; r++) { const dr = db * r; if (dr < depthMM) addLine(C, x, W, H, dr / pa, A * along * Math.pow(0.42, r - 1)); }
      }
    }
    // skin entry and lens ringing
    addLine(C, x, W, H, 0.3 / pa, 0.9); addLine(C, x, W, H, 0.75 / pa, 0.5); addLine(C, x, W, H, 1.4 / pa, 0.25);
    for (let y = 0; y < H; y++) {
      const d = (y + 0.5) * pa, w = w0 + d, i = y * W + x;
      while (k < sg.length - 1 && sg[k][1] <= d) {
        const prev = sg[k][2], next = sg[k + 1][2];
        if (next === 'bone') boneBelow = true;
        if (next === 'lung' || next === 'bowel') { gasBelow = true; gasD = sg[k + 1][0]; }
        if ((prev === 'artery' || prev === 'vein' || prev === 'fluid') && next !== prev) enh *= 1.7;
        k++;
      }
      const seg = sg[k], c = d < 2.0 ? 'dermis' : seg[2], id = seg[3] || 0;
      let r, coh = 0;
      switch (c) {
        case 'dermis': r = d < 0.5 ? 0.003 : 0.32 * (0.6 + 0.8 * vnoise(u / 1.2, w / 0.3)); break;
        case 'fat': {
          const t = 0.12;
          const al = u * Math.cos(t) + w * Math.sin(t), ac = -u * Math.sin(t) + w * Math.cos(t) + 1.2 * Math.sin(u / 9) + 0.8 * Math.sin(u / 4.3 + 1);
          const n = vnoise(al / 5.5, ac / 0.42);
          r = 0.015; coh = 0.08 * sm(0.78, 0.92, n); break; }
        case 'muscle': case 'heart': {
          const th = (hh(id, 7) - 0.5) * 0.3 * fib;
          const al = u * Math.cos(th) + w * Math.sin(th), ac = -u * Math.sin(th) + w * Math.cos(th) + 0.6 * Math.sin(u / 17 + id) * fib;
          const n = vnoise(al / Ls, ac / 0.36 + id * 3.1), n3 = vnoise(al / (Ls * 0.65) + 50, ac / 0.27 + 9 + id);
          const n2 = vnoise(al / (Ls * 2.3) + 17, ac / 1.6);
          const patch = 0.6 + 0.75 * vnoise(u / 11 + id, w / 7);
          r = (0.008 + 0.03 * sm(0.55, 0.8, n) + 0.02 * n2) * patch; coh = (0.11 * sm(0.72, 0.88, n) + 0.07 * sm(0.78, 0.92, n3)) * patch;
          if (c === 'heart') r *= 0.6; break; }
        case 'tendon': { const n = vnoise(u / (1 + 6 * fib), w / 0.25); r = 0.22 + 0.4 * n; break; }
        case 'organ': r = 0.09 * (0.75 + 0.5 * vnoise(u / 3, w / 3)); break;
        case 'bowel': r = 0.18; break;
        case 'lung': r = 0.05 * (0.5 + vnoise(u / 6, w / 1.5)); break;
        case 'cartilage': r = 0.002; break;
        case 'artery': case 'vein': case 'fluid': r = 0.0004; break;
        case 'bone': r = 0; break;
        default: r = 0.03;
      }
      if (boneBelow && c === 'bone') trans = Math.min(trans, 0.012);
      if (gasBelow && d > gasD + 0.6) trans = Math.min(trans, 0.3);
      R[i] = r * enh; G[i] = trans; C[i] += coh * enh * (0.85 + 0.3 * hh(x >> 3, y));
    }
  }
  // scatterers: complex amplitudes fixed to world coordinates
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    const iw = Math.round((w0 + (y + 0.5) * pa) / pa);
    for (let x = 0; x < W; x++) {
      const iu = Math.round((u0 + ((x + 0.5) / W - 0.5) * widthMM) / pl), i = y * W + x;
      const s = Math.sqrt(R[i]) * G[i];
      re[i] = s * (hh(iu, iw) - 0.5) + C[i] * G[i]; im[i] = s * (hh(iu + 91711, iw - 5113) - 0.5);
    }
  }
  // axial pulse (~0.22 mm sigma)
  const ka = gauss(Math.max(0.16 / pa, 0.75));
  conv(re, W, H, ka, true); conv(im, W, H, ka, true);
  // lateral beam: narrowest at the focus, wider above and below
  const zf = Math.min(depthMM * 0.45, 30);
  const kl = [];
  for (let y = 0; y < H; y++) { const z = (y + 0.5) * pa; kl.push(gauss(Math.max(0.9, (0.75 + 0.025 * Math.abs(z - zf) + (z < 6 ? 0.1 * (6 - z) : 0)) / pl))); }
  convRows(re, W, H, kl); convRows(im, W, H, kl);
  // envelope, then a little incoherent averaging (what compounding does to the dark speckle nulls)
  const env = new Float32Array(N);
  for (let i = 0; i < N; i++) env[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
  const e2 = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; let s = 2 * env[i], q = 2;
    if (x > 0) { s += env[i - 1]; q++; } if (x < W - 1) { s += env[i + 1]; q++; } if (x > 1) { s += 0.5 * env[i - 2]; q += 0.5; } if (x < W - 2) { s += 0.5 * env[i + 2]; q += 0.5; }
    if (y > 0) { s += 0.7 * env[i - W]; q += 0.7; } if (y < H - 1) { s += 0.7 * env[i + W]; q += 0.7; }
    e2[i] = s / q;
  }
  env.set(e2);
  // residual attenuation after TGC, noise floor, log compression
  const out = new Float32Array(N), DR = o.DR ?? 46, ref = o.ref ?? 3, gam = o.gamma ?? 1.45;
  for (let y = 0; y < H; y++) {
    const z = (y + 0.5) * pa, att = Math.pow(10, -(0.9 * z / 10) / 20) * (1 + 0.12 * Math.exp(-Math.pow((z - zf) / 12, 2)));
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let e = env[i] * att;
      e = Math.sqrt(e * e + 0.00012 * (0.5 + hh(x * 7 + 3, y * 13 + (o.frame | 0)))) ; // electronic noise
      const db = 20 * Math.log10(e / ref + 1e-6);
      let v = (db + DR) / DR; v = v < 0 ? 0 : v > 1 ? 1 : v;
      const edge = Math.min(1, x / (W * 0.025), (W - 1 - x) / (W * 0.025));
      out[i] = Math.pow(v, gam) * Math.max(0, edge);
    }
  }
  // speckle reduction as scanners do: mostly lateral smoothing of the log image
  const px = new Uint8ClampedArray(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; let s = 4 * out[i], q = 4;
    for (let j = 1; j <= 3; j++) { const wgt = 4 - j; if (x - j >= 0) { s += wgt * out[i - j]; q += wgt; } if (x + j < W) { s += wgt * out[i + j]; q += wgt; } }
    if (y > 0) { s += out[i - W]; q++; } if (y < H - 1) { s += out[i + W]; q++; }
    px[i] = (0.3 * out[i] + 0.7 * s / q) * 255;
  }
  return px;
}

function addLine(C, x, W, H, yf, A) {
  const y0 = Math.floor(yf - 0.5), t = yf - 0.5 - y0;
  if (y0 >= 0 && y0 < H) C[y0 * W + x] += A * (1 - t);
  if (y0 + 1 >= 0 && y0 + 1 < H) C[(y0 + 1) * W + x] += A * t;
}
function edgeAmp(a, b, ia, ib) {
  if (b === 'bone') return 3.2;
  if (a === 'bone') return 0;
  if (a === b) return a === 'muscle' ? (ia !== ib ? 1.0 : 0) : 0.3; // septum between two muscles
  const s = new Set([a, b]);
  if (s.has('lung') || s.has('bowel')) return 3.0;
  if (s.has('muscle') && s.has('fat')) return 1.5;
  if (s.has('artery') || s.has('vein') || s.has('fluid')) return 0.9;
  if (s.has('tendon')) return 1.0;
  if (s.has('cartilage')) return 0.6;
  return 0.7;
}
function gauss(s) {
  const h = Math.max(1, Math.ceil(2.6 * s)), k = new Float32Array(2 * h + 1); let q = 0;
  for (let i = -h; i <= h; i++) { const v = Math.exp(-0.5 * (i / s) * (i / s)); k[i + h] = v; q += v * v; }
  const n = 1 / Math.sqrt(q); for (let i = 0; i < k.length; i++) k[i] *= n; // unit energy, so speckle level does not depend on the beam
  return k;
}
function conv(a, W, H, k, axial) {
  const h = (k.length - 1) >> 1, t = new Float32Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) { let s = 0; for (let j = -h; j <= h; j++) { const yy = y + j; if (yy >= 0 && yy < H) s += a[yy * W + x] * k[j + h]; } t[y] = s; }
    for (let y = 0; y < H; y++) a[y * W + x] = t[y];
  }
}
function convRows(a, W, H, ks) {
  const t = new Float32Array(W);
  for (let y = 0; y < H; y++) {
    const k = ks[y], h = (k.length - 1) >> 1, o = y * W;
    for (let x = 0; x < W; x++) { let s = 0; for (let j = -h; j <= h; j++) { const xx = x + j; if (xx >= 0 && xx < W) s += a[o + xx] * k[j + h]; } t[x] = s; }
    a.set(t, o);
  }
}
const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
function hh(ix, iy) { let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296; }
function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hh(ix, iy), b = hh(ix + 1, iy), c = hh(ix, iy + 1), d = hh(ix + 1, iy + 1);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}
