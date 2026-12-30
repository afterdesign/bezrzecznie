// Rysunki pikselowe tworzone w kodzie: kafle terenu i sprite'y drzew.
export const rnd = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

// ---------- kafle 64×64 px = 8×8 m ----------
export const TS = 64;
export const LAYERS = ['grass', 'meadow', 'field', 'forest', 'scrub', 'water', 'residential', 'asphalt', 'paving', 'dirt', 'path', 'sand', 'pitch', 'cemetery', 'parking', 'marking', 'crop', 'soil', 'grassF', 'meadowF', 'lawnF'];
// [tło, ciemniejszy, najciemniejszy, jaśniejszy]
const GREEN = [
  { g: ['#8fd86c', '#7cc95c', '#5fae4a', '#a9e884'], m: ['#7fcb5c', '#62b349', '#479238', '#b4e87c'], f: ['#6db35a', '#59a04b', '#458a40', '#86c56c'] },
  { g: ['#7fd062', '#6cc053', '#50a443', '#98e078'], m: ['#6fc052', '#52a842', '#388a37', '#a4dc6a'], f: ['#5aa652', '#4a9447', '#397f3e', '#74ba62'] },
  { g: ['#c3cc62', '#b2b953', '#958f41', '#d8da7c'], m: ['#c9b956', '#b39c45', '#8f7836', '#e6d779'], f: ['#b98d48', '#a4773e', '#865c33', '#d6a75a'] },
  { g: ['#a6b578', '#96a56a', '#7b8a58', '#b9c58c'], m: ['#b0a873', '#988f5f', '#7a724c', '#c9c18c'], f: ['#8d8a66', '#7c7857', '#656248', '#a39f79'] },
];
const FLOWERS = [['#fff4f8', '#ff9ec4', '#ffe066'], ['#ffffff', '#ff7a7a', '#ffd84a'], ['#ffe9b0', '#e0813a', '#c9503a'], ['#a6b578', '#96a56a', '#b9c58c']];

export function makeTiles(season) {
  const out = new Uint8Array(TS * TS * 4 * LAYERS.length), pal = GREEN[season];
  LAYERS.forEach((name, li) => {
    const R = rnd(li * 977 + 13), at = li * TS * TS * 4;
    const px = (x, y, c) => { const i = at + (((y % TS) + TS) % TS * TS + ((x % TS) + TS) % TS) * 4, k = typeof c === 'string' ? hex(c) : c; out[i] = k[0]; out[i + 1] = k[1]; out[i + 2] = k[2]; out[i + 3] = 255; };
    const fill = f => { for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) px(x, y, f(x, y)); };
    const many = (n, f) => { for (let i = 0; i < n; i++) f((R() * TS) | 0, (R() * TS) | 0, i); };
    const tuft = (x, y, d, l) => { px(x, y, d); px(x - 1, y - 1, d); px(x + 1, y - 1, d); px(x - 2, y - 2, l); px(x + 2, y - 2, l); px(x, y - 1, l); };
    const flower = (x, y) => { const c = FLOWERS[season][(R() * 3) | 0], m = '#ffd34d'; px(x, y - 1, c); px(x - 1, y, c); px(x + 1, y, c); px(x, y + 1, c); px(x, y, m); };
    const lawn = (p, soft) => {
      fill((x, y) => ((x >> 4) + (y >> 4)) & 1 ? p[0] : hex(p[0]).map((v, i) => v + (hex(p[1])[i] - v) * soft));
      many(20, (x, y) => tuft(x, y, p[1], p[3]));
      many(8, (x, y) => tuft(x, y, p[2], p[0]));
    };
    const tall = p => { // wysoka trawa: kępki w rzędach
      fill(() => p[1]);
      for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
        const x = c * 8 + (r & 1 ? 4 : 0), y = r * 8;
        for (const [dx, h] of [[0, 4], [2, 6], [4, 7], [6, 5]]) for (let k = 0; k < h; k++) px(x + dx + (k > h - 3 ? (dx < 3 ? -1 : 1) : 0), y + 7 - k, k > h - 3 ? p[3] : p[0]);
        for (let k = 0; k < 7; k++) px(x + k, y + 8, p[2]);
      }
    };
    switch (name) {
      case 'grass': lawn(pal.g, .55); break;
      case 'grassF': lawn(pal.g, .55); many(9, flower); break;
      case 'residential': lawn(pal.g, .35); break;
      case 'lawnF': lawn(pal.g, .35); many(5, flower); break;
      case 'meadow': tall(pal.m); break;
      case 'meadowF': tall(pal.m); many(12, flower); break;
      case 'forest': fill((x, y) => R() < .12 ? pal.f[2] : pal.f[1]); many(50, (x, y) => { px(x, y, pal.f[0]); px(x + 1, y, pal.f[0]); px(x, y + 1, pal.f[2]); }); break;
      case 'scrub': lawn(pal.f, .5); many(16, (x, y) => { for (let a = -2; a < 3; a++) for (let b = -2; b < 2; b++) if (a * a + b * b < 6) px(x + a, y + b, b < 0 ? pal.f[3] : pal.f[2]); }); break;
      case 'field': { const p = [['#b7d968', '#9cc454', '#86ad47'], ['#f0d36a', '#dcb74e', '#c19a3c'], ['#d8b979', '#c5a264', '#ab8850'], ['#b6a37c', '#a49068', '#8d7a56']][season];
        fill((x, y) => { const k = y % 8; return k === 7 ? p[2] : k > 4 ? p[1] : p[0]; }); many(90, (x, y) => px(x, y - y % 8 + 2, p[1])); many(60, (x, y) => px(x, y - y % 8 + 1, '#fff0a8')); break; }
      case 'crop': { const p = [['#a98358', '#6fc052', '#4fa544'], ['#9a774e', '#58b34a', '#3d9340'], ['#a98358', '#b3a04a', '#93803c'], ['#94805f', '#7f9d62', '#6a874f']][season];
        fill(() => p[0]); for (let y = 0; y < TS; y += 8) for (let x = 0; x < TS; x += 4) { const o = (y >> 3 & 1) * 2; px(x + o, y + 2, p[1]); px(x + o + 1, y + 2, p[1]); px(x + o, y + 3, p[1]); px(x + o + 2, y + 3, p[2]); px(x + o + 1, y + 4, p[2]); } break; }
      case 'soil': fill((x, y) => ['#c0966a', '#b98f64', '#ab8259', '#96704c'][Math.min((y % 8) >> 1, 3)]); many(60, (x, y) => px(x, y, '#cfa87b')); break;
      case 'water': fill(() => '#4fa3e3'); for (let i = 0; i < 12; i++) { const x = (R() * 64) | 0, y = i * 5 + 2, w = 5 + R() * 6; for (let k = 0; k < w; k++) { px(x + k, y - (k > 1 && k < w - 2 ? 1 : 0), '#8fd0f7'); px(x + k, y + 1, '#3f8ed2'); } } break;
      case 'asphalt': case 'parking': fill(() => R() < .06 ? '#8a8fa0' : '#949aab'); many(26, (x, y) => { px(x, y, '#a3a9b8'); px(x + 1, y, '#a3a9b8'); }); break;
      case 'paving': fill((x, y) => { const r = y >> 2, o = r & 1 ? 4 : 0; return y % 4 === 3 || (x + o) % 8 === 7 ? '#b9a48e' : (((x + o) >> 3) * 7 + r * 5) % 4 === 0 ? '#dac6ae' : '#d0baa1'; }); break;
      case 'dirt': fill(() => '#d9b98a'); many(40, (x, y) => { px(x, y, '#c4a171'); px(x + 1, y, '#c4a171'); }); many(24, (x, y) => px(x, y, '#ecd2a6')); break;
      case 'path': fill(() => '#ecd9ab'); many(26, (x, y) => { px(x, y, '#d8c08d'); px(x + 1, y, '#d8c08d'); px(x, y - 1, '#f8ebc8'); }); break;
      case 'sand': fill(() => '#f3dd9c'); many(60, (x, y) => px(x, y, '#dfc37c')); break;
      case 'pitch': fill((x) => (x >> 4) & 1 ? '#5fbe5a' : '#6fce66'); break;
      case 'cemetery': lawn(pal.g, .5); many(12, (x, y) => { for (let a = 0; a < 3; a++) for (let b = 0; b < 4; b++) px(x + a, y + b, b < 1 ? '#e8e8ee' : '#a9adba'); }); break;
      default: fill(() => '#ffffff');
    }
  });
  return out;
}

// ---------- atlas drzew: 8 rysunków po 64×64 px ----------
export const CELL = 64, KINDS = 8; // 0-2 liściaste, 3 wysokie, 4-5 iglaste, 6 krzew, 7 kwitnące lub jaśniejsze
const LEAF = [
  [['#a8e070', '#74c456', '#4a9f4a', '#2f7446'], ['#b8e86c', '#86cc50', '#5aa745', '#377a41'], ['#ffd9e8', '#ffb3d0', '#e88bb4', '#b8628f']],
  [['#8fdc62', '#55b54c', '#36914a', '#23694a'], ['#a6e063', '#6cc04c', '#459a46', '#2c7145'], ['#c4e86c', '#90cc50', '#62a546', '#3f7b40']],
  [['#ffc65c', '#f09a3c', '#cc6a34', '#924432'], ['#ff9a62', '#e2663e', '#b84438', '#823038'], ['#ffe36e', '#eec04a', '#c8923a', '#8f6633']],
  [['#b9a083', '#94795f', '#6f5747', '#4d3c38'], ['#a8917a', '#876e5a', '#665044', '#483834'], ['#b9a083', '#94795f', '#6f5747', '#4d3c38']],
];
const PINE = [['#6fc47a', '#3f9a62', '#2a7755', '#1b5448'], ['#5cb56e', '#358c5b', '#246c50', '#174b43'], ['#5fae68', '#3a8a5a', '#28694f', '#1a4a41'], ['#5a9c74', '#3a7d60', '#296250', '#1b4642']];
const INK = [30, 44, 62];

export function makeTrees(season, snow) {
  const W = CELL * KINDS, img = new Uint8ClampedArray(W * CELL * 4);
  const bare = season === 3;
  for (let k = 0; k < KINDS; k++) {
    const R = rnd(k * 131 + 7), buf = new Int16Array(CELL * CELL).fill(-1), cols = [];
    const add = c => cols.push(hex(c)) - 1;
    const put = (x, y, c) => { x |= 0; y |= 0; if (x > 0 && y > 0 && x < CELL - 1 && y < CELL - 1) buf[y * CELL + x] = c; };
    const wood = [add('#b98a5c'), add('#8d6240'), add('#64432f')], white = add('#f4f9ff'), snowSh = add('#c9dcef');
    const trunk = (x, y0, y1, w) => { for (let y = y0; y <= y1; y++) for (let i = 0; i < w; i++) put(x - w / 2 + i, y, wood[i < 1 ? 0 : i < w - 2 ? 1 : 2]); };
    const pine = k === 4 || k === 5;
    if (pine) {
      const p = PINE[season].map(add), rows = k === 4 ? 4 : 5, wmax = k === 4 ? 22 : 17;
      trunk(32, 54, 61, 6);
      for (let r = rows - 1; r >= 0; r--) {
        const top = 3 + r * (46 / rows), h = 46 / rows + 9, w = wmax * (.42 + .58 * (r + 1) / rows);
        for (let y = 0; y < h; y++) {
          const half = w * Math.pow(y / h, .8), sc = Math.sin(y * 9) * 0;
          for (let x = -half + sc; x <= half; x++) {
            const edge = y > h - 4 && ((x + 60) | 0) % 6 < 2; if (edge && y > h - 2) continue;
            const t = x / (half + .1); let s = t < -.35 ? 0 : t < .3 ? 1 : 2;
            if (y > h - 4) s = Math.min(s + 1, 3); if (((x * 1.3 + y * 2 + 90) | 0) % 9 === 0) s = Math.min(s + 1, 3);
            put(32 + x, top + y, snow && y < h * .62 && t < .55 && ((x + y * 3 + 90) | 0) % 7 ? (t < .1 ? white : snowSh) : p[s]);
          }
        }
      }
    } else if (bare && k !== 6) { // zimą korona z samych gałęzi
      const br = (x, y, a, len, w) => {
        for (let i = 0; i < len; i++) { x += Math.cos(a); y += Math.sin(a); for (let j = 0; j < w; j++) put(x + j, y, wood[j < 1 ? 1 : 2]); if (snow && w < 3 && Math.abs(Math.cos(a)) > .35) put(x, y - 1, white); }
        if (len > 4) { const n = w > 2 ? 3 : 2; for (let i = 0; i < n; i++) br(x, y, a + (i - (n - 1) / 2) * (.75 + R() * .3) + (R() - .5) * .3, len * (.62 + R() * .16), Math.max(1, w - 2)); }
      };
      br(30, 61, -Math.PI / 2 + (R() - .5) * .1, k === 3 ? 21 : 17, 5);
    } else {
      const set = LEAF[season][k === 7 ? 2 : k === 1 || k === 6 ? 1 : 0].map(add), bush = k === 6;
      const cx = 32, cy = bush ? 49 : k === 3 ? 27 : 26, rx = bush ? 17 : k === 3 ? 17 : 24, ry = bush ? 10 : k === 3 ? 23 : 20;
      if (!bush) trunk(32, 40, 61, k === 3 ? 6 : 8);
      const cl = []; // kępy liści od dolnych do górnych, każda z własnym światłem
      const n = bush ? 12 : 34;
      for (let i = 0; i < n; i++) { const a = i * 2.39996, r = Math.sqrt((i + .5) / n); cl.push([cx + Math.cos(a) * r * (rx - 5), cy + Math.sin(a) * r * (ry - 5), (bush ? 5.5 : 7) + R() * 2]); }
      cl.sort((a, b) => b[1] - a[1]);
      for (const [x, y, r] of cl) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const d = (dx * dx + dy * dy) / (r * r); if (d > 1) continue;
        const l = (-dx * .55 - dy * .83) / r, g = ((x - cx) * -.35 / rx + (y - cy) * -.75 / ry);
        const v = l * .62 + g * .75; let s = v > .5 ? 0 : v > .02 ? 1 : v > -.45 ? 2 : 3;
        if (d > .8 && l < -.2) s = 3;
        put(x + dx, y + dy, snow && v > .42 ? (v > .62 ? white : snowSh) : set[s]);
      }
    }
    for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
      const i = y * CELL + x, o = (y * W + k * CELL + x) * 4; let c = buf[i] >= 0 ? cols[buf[i]] : null;
      if (!c && ((x > 0 && buf[i - 1] >= 0) || (x < CELL - 1 && buf[i + 1] >= 0) || (y > 0 && buf[i - CELL] >= 0) || (y < CELL - 1 && buf[i + CELL] >= 0)) && !(bare && !pine && k !== 6)) c = INK;
      if (c) { img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; img[o + 3] = 255; }
    }
  }
  return new ImageData(img, W, CELL);
}
