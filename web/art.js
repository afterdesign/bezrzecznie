// Miękkie, malowane tekstury terenu i bryły drzew tworzone w kodzie.
import * as THREE from './vendor/three.module.min.js';
export const rnd = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// ---------- tekstury 256×256 px = 16×16 m ----------
export const TS = 256;
export const LAYERS = ['grass', 'meadow', 'field', 'forest', 'scrub', 'water', 'residential', 'asphalt', 'paving', 'dirt', 'path', 'sand', 'pitch', 'cemetery', 'parking', 'marking', 'crop', 'soil', 'grassF', 'meadowF', 'lawnF'];
// [tło, ciemniejszy, najciemniejszy, jaśniejszy]
const GREEN = [
  { g: ['#86d05e', '#74c052', '#58a344', '#a6e67c'], m: ['#79c452', '#62ae46', '#478f3a', '#a8e070'], f: ['#64a854', '#529548', '#3f803c', '#82c268'] },
  { g: ['#74c653', '#63b548', '#48963a', '#96dc70'], m: ['#69b848', '#54a23e', '#3b8434', '#98d462'], f: ['#549c4a', '#45893f', '#347236', '#70b65a'] },
  { g: ['#bcc45a', '#aab04c', '#8a8a3c', '#d4d678'], m: ['#c4b050', '#ae9640', '#8a7434', '#e2d272'], f: ['#b48846', '#9c723c', '#805a32', '#d2a258'] },
  { g: ['#a2b076', '#92a068', '#788656', '#b6c28a'], m: ['#aca26e', '#948a5c', '#78704a', '#c6be8a'], f: ['#888664', '#787454', '#646046', '#9c9878'] },
];
const FLOWERS = [['#ffffff', '#ff9ec4', '#ffe066'], ['#ffffff', '#ff7f8a', '#ffd84a'], ['#ffe9b0', '#e8944a', '#d0604a'], []];

export function makeTiles(season) {
  const S = TS, out = new Uint8Array(S * S * 4 * LAYERS.length), pal = GREEN[season];
  const cv = document.createElement('canvas'); cv.width = cv.height = S; const x = cv.getContext('2d', { willReadFrequently: true });
  LAYERS.forEach((name, li) => {
    const R = rnd(({ grassF: 0, meadowF: 1, lawnF: 6 }[name] ?? li) * 977 + 13);
    const fill = c => { x.globalAlpha = 1; x.fillStyle = c; x.fillRect(0, 0, S, S); };
    const wrap = (px, py, r, f) => { for (const a of [-S, 0, S]) for (const b of [-S, 0, S]) if (px + a > -r && px + a < S + r && py + b > -r && py + b < S + r) { x.save(); x.translate(px + a, py + b); f(); x.restore(); } };
    const blobs = (n, cols, r0, r1, al) => { for (let i = 0; i < n; i++) { const r = r0 + R() * (r1 - r0), c = cols[(R() * cols.length) | 0]; wrap(R() * S, R() * S, r, () => { const g = x.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, c); g.addColorStop(1, c + '00'); x.globalAlpha = al; x.fillStyle = g; x.beginPath(); x.arc(0, 0, r, 0, 7); x.fill(); }); } };
    const tufts = (n, len, dark, light, al = .5) => { x.lineCap = 'round'; for (let i = 0; i < n; i++) { const l = len * (.7 + R() * .6), t = R(); wrap(R() * S, R() * S, l * 2, () => { for (let k = -1; k < 2; k++) { x.globalAlpha = al; x.lineWidth = len * .2; x.strokeStyle = t < .5 ? dark : light; x.beginPath(); x.moveTo(k * l * .16, 0); x.quadraticCurveTo(k * l * .25, -l * .6, k * l * .55, -l); x.stroke(); } }); } };
    const flowers = n => { const F = FLOWERS[season]; if (!F.length) return; for (let i = 0; i < n; i++) { const c = F[(R() * 3) | 0]; wrap(R() * S, R() * S, 8, () => { x.globalAlpha = .3; x.fillStyle = pal.g[2]; x.beginPath(); x.ellipse(1, 2.5, 5, 3.5, 0, 0, 7); x.fill(); x.globalAlpha = 1; x.fillStyle = c; for (let k = 0; k < 5; k++) { x.beginPath(); x.arc(Math.cos(k * 1.257) * 2.5, Math.sin(k * 1.257) * 2.5, 2, 0, 7); x.fill(); } x.fillStyle = '#ffc93c'; x.beginPath(); x.arc(0, 0, 1.6, 0, 7); x.fill(); }); } };
    const lawn = (p, n) => { fill(p[0]); blobs(34, [p[1], p[3]], 18, 52, .4); tufts(n, 7, p[2], p[3], .38); };
    const rows = (a, b, n) => { const h = S / n; for (let i = 0; i < n; i++) { const g = x.createLinearGradient(0, i * h, 0, (i + 1) * h); g.addColorStop(0, b); g.addColorStop(.35, a); g.addColorStop(.7, a); g.addColorStop(1, b); x.globalAlpha = 1; x.fillStyle = g; x.fillRect(0, i * h, S, h + 1); } };
    const pebbles = (n, cols, r) => { for (let i = 0; i < n; i++) { const c = cols[(R() * cols.length) | 0], q = r * (.5 + R()); wrap(R() * S, R() * S, q, () => { x.globalAlpha = .55; x.fillStyle = c; x.beginPath(); x.ellipse(0, 0, q, q * .75, R() * 3, 0, 7); x.fill(); }); } };
    switch (name) {
      case 'grass': case 'grassF': lawn(pal.g, 120); if (name === 'grassF') flowers(16); break;
      case 'residential': case 'lawnF': lawn(pal.g, 60); if (name === 'lawnF') flowers(9); break;
      case 'meadow': case 'meadowF': fill(pal.m[0]); blobs(30, [pal.m[1], pal.m[3]], 20, 55, .5); tufts(330, 13, pal.m[2], pal.m[3], .42); if (name === 'meadowF') flowers(26); break;
      case 'forest': fill(pal.f[1]); blobs(40, [pal.f[0], pal.f[2]], 14, 44, .6); tufts(70, 8, pal.f[2], pal.f[3], .35); break;
      case 'scrub': lawn(pal.f, 160); blobs(20, [pal.f[2]], 10, 22, .5); break;
      case 'field': { const p = [['#b4d566', '#98c050', '#d4ec8c'], ['#f0d068', '#dab44a', '#fff0a4'], ['#d6b676', '#c09c5c', '#ecd29a'], ['#b4a07a', '#9e8a62', '#c8b692']][season]; rows(p[0], p[1], 10); tufts(420, 9, p[1], p[2], .5); break; }
      case 'crop': { const p = [['#a98358', '#6abf50', '#96dc70'], ['#9a774e', '#54ae48', '#84cc64'], ['#a98358', '#b3a04a', '#d2c068'], ['#94805f', '#7f9d62', '#a0ba80']][season]; fill(p[0]); blobs(14, ['#7c5e3c'], 20, 50, .3); for (let r = 0; r < 8; r++) for (let c = 0; c < 20; c++) wrap(c * 12.8 + R() * 4, r * 32 + 16 + R() * 3, 12, () => { x.globalAlpha = .3; x.fillStyle = '#5a4028'; x.beginPath(); x.ellipse(2, 5, 9, 6, 0, 0, 7); x.fill(); x.globalAlpha = 1; x.fillStyle = p[1]; x.beginPath(); x.ellipse(0, 0, 8.5, 8, 0, 0, 7); x.fill(); x.globalAlpha = .7; x.fillStyle = p[2]; x.beginPath(); x.ellipse(-2, -2.5, 4.5, 3.5, 0, 0, 7); x.fill(); }); break; }
      case 'soil': rows('#bd9368', '#9c754e', 12); blobs(20, ['#caa27a', '#8c6844'], 12, 40, .3); break;
      case 'water': fill('#4fb2ea'); break;
      case 'asphalt': case 'parking': fill('#9aa1b0'); blobs(26, ['#a8aebc', '#8b92a2'], 20, 60, .45); pebbles(120, ['#aeb4c0', '#878e9e'], 1.3); break;
      case 'paving': fill('#bba58c'); for (let r = 0; r < 16; r++) for (let c = 0; c < 9; c++) { const w = S / 8, h = S / 16, px = c * w - (r & 1 ? w / 2 : 0), t = rnd(r * 9 + c % 8)(); x.globalAlpha = 1; x.fillStyle = t < .35 ? '#dcc8b0' : t < .7 ? '#d2bca2' : '#cab296'; x.beginPath(); x.roundRect(px + 1, r * h + 1, w - 2, h - 2, 3); x.fill(); } break;
      case 'dirt': fill('#d6b587'); blobs(30, ['#c49e6e', '#e6cca0'], 16, 50, .5); pebbles(70, ['#b8935f', '#efdab6'], 2.4); break;
      case 'path': fill('#ead6a8'); blobs(26, ['#dcc48e', '#f6e8c6'], 16, 46, .5); pebbles(60, ['#cdb27a', '#fbf2da'], 2); break;
      case 'sand': fill('#f2dc9c'); blobs(30, ['#e4c880', '#fcecbc'], 14, 40, .5); break;
      case 'pitch': for (let i = 0; i < 4; i++) { x.globalAlpha = 1; x.fillStyle = i & 1 ? '#5cbc56' : '#6acb60'; x.fillRect(i * S / 4, 0, S / 4, S); } tufts(60, 5, '#4ba648', '#86dc78', .3); break;
      case 'cemetery': lawn(pal.g, 60); for (let i = 0; i < 24; i++) { x.globalAlpha = 1; x.fillStyle = '#b4b8c4'; x.beginPath(); x.roundRect((i % 6) * 42 + 10, (i / 6 | 0) * 64 + 14, 16, 30, 3); x.fill(); x.fillStyle = '#dcdfe8'; x.beginPath(); x.roundRect((i % 6) * 42 + 10, (i / 6 | 0) * 64 + 10, 16, 9, 4); x.fill(); } break;
      default: fill('#ffffff');
    }
    out.set(x.getImageData(0, 0, S, S).data, li * S * S * 4);
  });
  return out;
}

// ---------- drzewa: wysokość 1, szerokość korony 1 ----------
// leaf: 0 pień, 1 liście; sh: jasność od dołu (0) do góry (1)
class Build {
  p = []; n = []; l = []; s = [];
  add(g, leaf, map, nrm, sh) {
    g = g.index ? g.toNonIndexed() : g; const a = g.attributes.position, b = g.attributes.normal, v = new THREE.Vector3(), q = new THREE.Vector3();
    for (let i = 0; i < a.count; i++) { v.fromBufferAttribute(a, i); q.fromBufferAttribute(b, i); const u = v.clone(); map(v); nrm ? nrm(q, u, v) : 0; q.normalize(); this.p.push(v.x, v.y, v.z); this.n.push(q.x, q.y, q.z); this.l.push(leaf); this.s.push(sh ? sh(v) : .5); }
    return this;
  }
  done() { const g = new THREE.BufferGeometry(), f = (k, a, n) => g.setAttribute(k, new THREE.Float32BufferAttribute(a, n)); f('position', this.p, 3); f('normal', this.n, 3); f('leaf', this.l, 1); f('sh', this.s, 1); return g; }
}
const trunk = (b, h, r, k) => b.add(new THREE.CylinderGeometry(r * .75, r * 1.3, h, k, 1, true), 0, v => { v.y += h / 2; });
const blob = (b, x, y, z, rx, ry, det, cy) => b.add(new THREE.IcosahedronGeometry(1, det), 1, v => v.set(x + v.x * rx, y + v.y * ry, z + v.z * rx), (q, u, v) => { q.copy(u).normalize().multiplyScalar(.6).add(new THREE.Vector3(v.x * 1.6, (v.y - cy) * 1.8, v.z * 1.6)); }, v => Math.min(Math.max((v.y - cy) / .62 + .5, 0), 1));
function leafy(lod) {
  const b = new Build(); trunk(b, .4, .055, [9, 6, 3][lod]);
  if (lod === 2) { blob(b, 0, .64, 0, .48, .36, 0, .62); return b.done(); }
  blob(b, 0, .64, 0, .38, .32, lod ? 1 : 2, .62);
  const n = lod ? 4 : 9; for (let i = 0; i < n; i++) { const a = i * 2.4 + .4, h = i / (n - 1), y = .46 + h * .34, r = .29 * Math.sqrt(1 - (h * .85) ** 2); blob(b, Math.cos(a) * r, y, Math.sin(a) * r, .2 + .03 * (i % 3), .16 + .02 * (i % 2), lod ? 1 : 2, .62); }
  return b.done();
}
function pine(lod) {
  const b = new Build(); trunk(b, .2, .05, [8, 5, 3][lod]); const n = [4, 3, 1][lod], k = [14, 8, 5][lod];
  for (let i = 0; i < n; i++) { const t = i / n, r = .5 * (1 - t * .72), y0 = .12 + t * .66, h = n === 1 ? .88 : (1 - y0) * (i === n - 1 ? 1 : .62);
    b.add(new THREE.ConeGeometry(r, h, k, n === 1 ? 1 : 3, false), 1, v => { const w = (v.y + h / 2) / h, c = Math.hypot(v.x, v.z), a = Math.atan2(v.z, v.x), m = 1 + (lod ? 0 : .07 * Math.cos(a * 7) * (1 - w)); v.x *= m * (1 - .22 * Math.sin(w * Math.PI)); v.z *= m * (1 - .22 * Math.sin(w * Math.PI)); v.y = y0 + w * h - (c > r * .9 ? .02 : 0); }, (q, u, v) => { if (q.y > -.5) q.set(v.x * 2, .28, v.z * 2); }, v => .15 + .85 * Math.min(1, (v.y - y0) / h * .7 + t * .35)); }
  return b.done();
}
function bush(lod) {
  const b = new Build(); if (lod === 2) { blob(b, 0, .4, 0, .5, .5, 0, .4); return b.done(); }
  for (const [x, z, r, y] of [[0, 0, .36, .5], [-.24, .1, .26, .36], [.25, .06, .27, .38], [.02, -.22, .26, .4], [.04, .24, .24, .32]]) blob(b, x, y, z, r, r * 1.25, lod ? 1 : 2, .4);
  return b.done();
}
function bare(lod) {
  const b = new Build(), R = rnd(5), up = new THREE.Vector3(0, 1, 0);
  const br = (o, d, len, r, k) => { const e = o.clone().addScaledVector(d, len), q = new THREE.Quaternion().setFromUnitVectors(up, d), mid = o.clone().lerp(e, .5);
    b.add(new THREE.CylinderGeometry(r * .6, r, len, k > 1 ? [6, 4, 3][lod] : 3, 1, true), 0, v => v.applyQuaternion(q).add(mid), n => n.applyQuaternion(q));
    if (k <= (lod === 2 ? 2 : lod)) return; const n = lod === 2 ? 3 : 4; for (let i = 0; i < n; i++) { const a = i * 6.28 / n + R() * 1.2, t = .5 + R() * .35; br(e, d.clone().multiplyScalar(1).add(new THREE.Vector3(Math.cos(a) * t, .12, Math.sin(a) * t)).normalize(), len * (.62 + R() * .14), r * .6, k - 1); } };
  br(new THREE.Vector3(), up.clone(), .36, .05, 3); return b.done();
}
export const treeGeo = [0, 1, 2].map(l => ({ leaf: leafy(l), pine: pine(l), bush: bush(l), bare: bare(l) }));
// kolory koron: [liściaste ×3, wysokie, iglaste ×2, krzew, kwitnące]
export const treeCol = [
  ['#7ccc4e', '#8fd652', '#68bc4c', '#76c44a', '#3f9c62', '#358c58', '#6cbc4a', '#ffb0d0'],
  ['#58b044', '#6abc46', '#46a044', '#54a840', '#2f8656', '#28784e', '#50a640', '#84c848'],
  ['#ee9838', '#e06a3c', '#e8bc42', '#d6843a', '#3a8656', '#30784e', '#b89a40', '#d24c40'],
  ['#8c705a', '#80664f', '#94785f', '#866a54', '#3e7e60', '#347054', '#86785a', '#8c705a'],
];
