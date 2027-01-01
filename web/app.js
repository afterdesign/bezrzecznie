import * as THREE from './vendor/three.module.min.js';
import { makeTiles, treeGeo, treeCol, LAYERS, TS } from './art.js';

const FONT = '"Baloo 2", Nunito, system-ui, sans-serif';

const $ = id => document.getElementById(id);
const canvas = $('c');
const get = async (u, t = 'json') => { const r = await fetch('data/' + u, { cache: 'no-cache' }); if (!r.ok) throw new Error(u + ': ' + r.status); return r[t](); };
// .gz rozpakowujemy sami, chyba że serwer już to zrobił
const bin = async u => { const b = await get(u, 'arrayBuffer'), h = new Uint8Array(b, 0, 2); return h[0] === 31 && h[1] === 139 ? new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : b; };
const pic = u => get(u, 'blob').then(b => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none', imageOrientation: 'none' }));
const [meta, bjson, bbin, tbin, trbin, cover, sdf, net, permits, trash, yards] = await Promise.all([
  get('meta.json'), get('buildings.json'), bin('buildings.bin.gz'), bin('terrain.bin.gz'), bin('trees.bin.gz'),
  pic('cover.png'), pic('sdf.png'), get('network.json'), get('permits.json'), get('odpady.json').catch(() => null), get('fences.json').catch(() => []),
]).catch(e => { $('load').textContent = 'Nie udało się wczytać mapy. Odśwież stronę.'; throw e; });

const [W, H] = meta.extent, LAT = 53.458, LON = 14.455;
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const vhash = (x, y) => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const nf = new Intl.NumberFormat('pl-PL');
const el = (tag, txt, cl) => { const e = document.createElement(tag); if (txt != null) e.textContent = txt; if (cl) e.className = cl; return e; };

// ---------- scena ----------
const renderer = (() => { try { return new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' }); } catch (e) { $('load').textContent = 'Ta przeglądarka nie obsługuje grafiki 3D (WebGL 2). Otwórz mapę w innej albo na innym urządzeniu.'; throw e; } })();
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
const scene = new THREE.Scene();
const FOV = 26, cam = new THREE.PerspectiveCamera(FOV, 1, 10, 6000);
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0006;
const sky = new THREE.HemisphereLight(0xffffff, 0x889977, 1.2);
scene.add(sun, sun.target, sky);
const U = { uNight: { value: 0 }, uSnow: { value: 0 }, uWet: { value: 0 }, uCloud: { value: 0 }, uT: { value: 0 }, uSel: { value: -1 }, uPx: { value: .5 }, uLight: { value: new THREE.Color(1, 1, 1) }, uRight: { value: new THREE.Vector3(1, 0, 0) }, uWind: { value: .4 } };

// ---------- teren ----------
const T = meta.terrain, hgt = new Uint16Array(tbin);
const ground = (x, z) => {
  const c = clamp((x + W / 2) / T.step, 0, T.cols - 1.001), r = clamp((z + H / 2) / T.step, 0, T.rows - 1.001);
  const c0 = c | 0, r0 = r | 0, a = c - c0, b = r - r0, i = r0 * T.cols + c0;
  return T.base + ((hgt[i] * (1 - a) + hgt[i + 1] * a) * (1 - b) + (hgt[i + T.cols] * (1 - a) + hgt[i + T.cols + 1] * a) * b) / 100;
};
const rawTex = (im, f) => { const t = new THREE.Texture(im); t.flipY = false; t.generateMipmaps = false; t.minFilter = t.magFilter = f; t.needsUpdate = true; return t; };
const tiles = new THREE.DataArrayTexture(new Uint8Array(TS * TS * 4 * LAYERS.length), TS, TS, LAYERS.length);
tiles.colorSpace = THREE.SRGBColorSpace; tiles.wrapS = tiles.wrapT = THREE.RepeatWrapping; tiles.magFilter = THREE.LinearFilter; tiles.anisotropy = 8; tiles.minFilter = THREE.LinearMipmapLinearFilter; tiles.generateMipmaps = true;
const noise = (() => { // gotowy szum zamiast liczenia go w każdym pikselu
  const d = new Uint8Array(65536); for (let i = 0; i < 65536; i++) d[i] = vhash(i & 255, i >> 8) * 255;
  const t = new THREE.DataTexture(d, 256, 256, THREE.RedFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
})();
let terrainLod;
const inside = (() => { // maska obrębu, miękko przygaszona poza granicą
  const c = document.createElement('canvas'); c.width = W / 4; c.height = H / 4; const x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#fff'; x.beginPath();
  meta.boundary.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo']((a + W / 2) / 4, (b + H / 2) / 4)); x.fill();
  const t = new THREE.CanvasTexture(c); t.flipY = false; return t;
})();
{
  let g = new THREE.PlaneGeometry(W, H, T.cols - 1, T.rows - 1).rotateX(-Math.PI / 2), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, T.base + hgt[i] / 100);
  g.computeVertexNormals();
  const m = new THREE.MeshLambertMaterial(), L = n => LAYERS.indexOf(n) + '.';
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, U, { tCover: { value: rawTex(cover, THREE.NearestFilter) }, tSdf: { value: rawTex(sdf, THREE.LinearFilter) }, tTiles: { value: tiles }, tNoise: { value: noise }, tIn: { value: inside } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      precision highp sampler2DArray;
      uniform sampler2D tCover, tSdf, tIn, tNoise; uniform sampler2DArray tTiles; uniform float uSnow, uWet, uCloud, uT, uPx, uNight; varying vec3 vW;
      float hh(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.13 + p.y); }
      float vn(vec2 p){ vec2 i = floor(p), f = p - i; return textureLod(tNoise, (i + f * f * (3. - 2. * f) + .5) / 256., 0.).r; }
      vec2 gX, gY; vec3 tl(float l){ return textureGrad(tTiles, vec3(vW.xz / 16., l), gX, gY).rgb; }
      float fl(float cls, float alt){ return alt < .7 ? cls : cls == ${L('grass')} ? ${L('grassF')} : cls == ${L('meadow')} ? ${L('meadowF')} : cls == ${L('residential')} ? ${L('lawnF')} : cls; }`)
      .replace('#include <map_fragment>', `
      vec2 w = vW.xz, uv0 = w / vec2(${W}., ${H}.) + .5, sz = vec2(textureSize(tCover, 0)); gX = dFdx(w) / 16.; gY = dFdy(w) / 16.;
      float px = max(length(fwidth(w)) * .6, .02), alt = hh(floor(w / 16.));
      vec2 wob = (vec2(vn(w * .4), vn(w * .4 + 57.)) - .5) * 2.2;                        // miękkie granice łąk i lasów
      vec3 k0 = texture(tCover, uv0).rgb;
      vec2 q0 = (uv0 + wob / vec2(${W}., ${H}.)) * sz - .5, fq = smoothstep(.1, .9, fract(q0)); ivec2 iq = ivec2(floor(q0)), mx = ivec2(sz) - 1;
      float c00 = floor(texelFetch(tCover, clamp(iq, ivec2(0), mx), 0).r * 255. + .5), c10 = floor(texelFetch(tCover, clamp(iq + ivec2(1, 0), ivec2(0), mx), 0).r * 255. + .5), c01 = floor(texelFetch(tCover, clamp(iq + ivec2(0, 1), ivec2(0), mx), 0).r * 255. + .5), c11 = floor(texelFetch(tCover, clamp(iq + 1, ivec2(0), mx), 0).r * 255. + .5);
      vec3 c = tl(fl(c00, alt)); if (c00 != c10 || c00 != c01 || c00 != c11) c = mix(mix(c, tl(fl(c10, alt)), fq.x), mix(tl(fl(c01, alt)), tl(fl(c11, alt)), fq.x), fq.y); // mieszanie tylko na granicach
      c *= .93 + .10 * vn(w / 23.) + .06 * vn(w / 90.);                                  // łagodne plamy światła
      vec3 snowC = vec3(.86, .92, .99);
      c = mix(c, snowC * (.90 + .12 * vn(w / 6.)), uSnow * (c00 == ${L('forest')} ? .8 : .94));
      vec3 S = (texture(tSdf, uv0).rgb * 255. - 128.) / 16.;
      vec3 dark = c * vec3(.70, .80, .74);
      float dp = S.g + (vn(w * 1.1) - .5) * .5;                                          // ścieżki i drogi gruntowe
      if (dp > -max(.7, px)) { vec3 qp = k0.b > .5 ? tl(${L('path')}) : tl(${L('dirt')}); qp = mix(qp, snowC * .95, uSnow * .6);
      c = mix(c, dark, smoothstep(-.7, 0., dp) * .7); c = mix(c, qp * mix(.86, 1., smoothstep(0., .6, dp)), smoothstep(-px, px, dp)); }
      float dr = S.r;                                                                    // jezdnie z krawężnikiem
      if (dr > -max(.8, px)) { vec3 qr = k0.g > .5 ? tl(${L('paving')}) : tl(${L('asphalt')}); qr = mix(qr, snowC * .84, uSnow * .4); qr *= 1. - .28 * uWet;
      if (uWet > .5) qr = mix(qr, vec3(.62, .74, .90) * (1. - .7 * uNight), smoothstep(.62, .78, vn(w * .35)) * .4);
      c = mix(c, c * .78, smoothstep(-.8, -.05, dr)); c = mix(c, mix(vec3(.88, .87, .83), snowC, uSnow * .7), smoothstep(-px, px, dr));
      c = mix(c, qr * mix(.80, 1., smoothstep(.35, 1.0, dr)), smoothstep(.32 - px, .32 + px, dr)); }
      float dw = S.b;                                                                    // woda
      if (dw > -1.) {
        float a1 = vn(w * .55 + vec2(uT * .35, uT * .2)), a2 = vn(w * .55 - vec2(uT * .28, -uT * .25) + 31.), ca = 1. - abs(a1 - a2) * 5.;
        vec3 q = mix(vec3(.30, .74, .86), vec3(.10, .42, .78), smoothstep(0., 7., dw)); q += vec3(.32, .36, .34) * smoothstep(.62, 1., ca) * .55;
        q = mix(q, vec3(.90, .98, 1.), smoothstep(.75, .35, dw + .25 * sin(uT * 1.2 + vn(w * .4) * 9.)) * .85); q = mix(q, vec3(.72, .85, .95), uSnow * .45);
        c = mix(mix(c, vec3(.50, .42, .30), smoothstep(-.9, -.1, dw)), q, smoothstep(-px, px, dw));
      }
      if (uCloud > 0.) c *= 1. - uCloud * .16 * smoothstep(.45, .62, vn(w / 170. + vec2(uT * .02, uT * .008)));
      float ins = texture(tIn, uv0).r;
      c = mix(mix(vec3(dot(c, vec3(.3, .6, .1))), c, .55) * vec3(.72, .78, .84), c, smoothstep(.3, .7, ins));
      diffuseColor.rgb = c;`);
  };
  // teren w kaflach: rysujemy tylko te w kadrze, a z daleka co drugi wierzchołek
  const C = 64, cut = (c0, r0, st) => { const ix = []; for (let r = r0; r < Math.min(r0 + C, T.rows - 1); r += st) for (let c = c0; c < Math.min(c0 + C, T.cols - 1); c += st) { const a = r * T.cols + c, b = a + st * T.cols; ix.push(a, b, a + st, b, b + st, a + st); }
    const q = new THREE.BufferGeometry(); for (const k in g.attributes) q.setAttribute(k, g.attributes[k]); q.setIndex(new THREE.BufferAttribute(new Uint32Array(ix), 1));
    const bb = new THREE.Box3(), v = new THREE.Vector3(); for (const i of ix) bb.expandByPoint(v.fromBufferAttribute(p, i)); q.boundingSphere = bb.getBoundingSphere(new THREE.Sphere()); return q; };
  const even = !((T.cols - 1) % 2 || (T.rows - 1) % 2), parts = [];
  for (let r = 0; r < T.rows - 1; r += C) for (let c = 0; c < T.cols - 1; c += C) { const near = cut(c, r, 1), mesh = new THREE.Mesh(near, m); mesh.receiveShadow = true; mesh.renderOrder = -10; scene.add(mesh); parts.push([mesh, near, even ? cut(c, r, 2) : near]); }
  terrainLod = far => { for (const [q, a, b] of parts) q.geometry = far ? b : a; };
}

// ---------- wstęgi i pola kładzione na ziemi ----------
const flat = (o = {}) => new THREE.MeshBasicMaterial({ depthTest: true, depthWrite: false, transparent: false, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40, side: THREE.DoubleSide, ...o });
function ribbon(out, pts, width, lift = .25, dash = 0, gap = 0) { // pts: [x,z,x,z...]
  let run = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const ax = pts[i - 2], az = pts[i - 1], bx = pts[i], bz = pts[i + 1], L = Math.hypot(bx - ax, bz - az); if (L < .01) continue;
    const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz * width / 2, nz = ux * width / 2;
    for (let s = 0; s < L;) {
      const ph = dash ? run % (dash + gap) : 0, on = !dash || ph < dash, e = Math.min(L, s + Math.min(6, dash ? (on ? dash - ph : dash + gap - ph) : 6));
      if (on) {
        const x0 = ax + ux * s, z0 = az + uz * s, x1 = ax + ux * e, z1 = az + uz * e, y0 = ground(x0, z0) + lift, y1 = ground(x1, z1) + lift;
        out.push(x0 + nx, y0, z0 + nz, x1 + nx, y1, z1 + nz, x1 - nx, y1, z1 - nz, x0 + nx, y0, z0 + nz, x1 - nx, y1, z1 - nz, x0 - nx, y0, z0 - nz);
      }
      run += e - s + 1e-6; s = e + 1e-6;
    }
  }
}
const geo = arr => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); return g; };
const lay = (arr, color, order, opacity = 1) => { const m = new THREE.Mesh(geo(arr), flat({ color, opacity })); m.renderOrder = order; m.frustumCulled = false; scene.add(m); return m; };
const border = (() => { const a = []; ribbon(a, [...meta.boundary.flat()], 1.8, .3, 7, 5); return lay(a, '#fff6d8', -8, .9); })();
{ const a = []; for (const [, main, parts] of net.streets) if (main) for (const p of parts) ribbon(a, p, .3, .12, 3, 5); lay(a, '#f4f1e6', -8); }

// ---------- budynki ----------
const items = bjson.items, N = bjson.n; let off = 0;
const take = (A, k) => { const a = new A(bbin, off, N * k); off += a.byteLength; return a; };
const bg = new THREE.BufferGeometry();
bg.setAttribute('position', new THREE.BufferAttribute(take(Int16Array, 3), 3));
bg.setAttribute('wall', new THREE.BufferAttribute(take(Int16Array, 4), 4));
const bid = take(Uint16Array, 1); bg.setAttribute('bid', new THREE.BufferAttribute(bid, 1));
{ const nb = new THREE.InterleavedBuffer(take(Int8Array, 4), 4); bg.setAttribute('normal', new THREE.InterleavedBufferAttribute(nb, 3, 0, true)); bg.setAttribute('slope', new THREE.InterleavedBufferAttribute(nb, 1, 3, true)); }
bg.setAttribute('tint', new THREE.BufferAttribute(take(Uint8Array, 4), 4));
const bmat = new THREE.MeshLambertMaterial();
bmat.onBeforeCompile = s => {
  Object.assign(s.uniforms, U);
  s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>
    attribute vec4 wall; attribute float bid; attribute float slope; attribute vec4 tint;
    varying vec4 vWall; varying float vSlope; varying vec3 vTint; flat varying float vKind; flat varying float vId; varying float vUp;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
    vWall = wall / 32.; vSlope = slope * 2.; vTint = pow(tint.rgb / 255., vec3(2.2)); vKind = tint.a; vId = bid; vUp = normal.y;`);
  s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
    uniform float uNight, uSnow, uSel, uPx, uWet;
    varying vec4 vWall; varying float vSlope; varying vec3 vTint; flat varying float vKind; flat varying float vId; varying float vUp;
    float vnb(vec2 p){ return .5 + .25 * sin(p.x * 1.7 + sin(p.y * 1.3)) + .25 * sin(p.y * 2.1 + sin(p.x)); }
    float h1(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }`)
    .replace('#include <color_fragment>', `
    vec3 col = vTint, glow = vec3(0.); float u = vWall.x, v = vWall.y, eu = max(fwidth(u), .004) * .7, ev = max(fwidth(v), .004) * .7;
    vec3 snowC = vec3(.90, .95, 1.);
    if (vKind < .5) {                                                       // dachówki
      float row = v / .55, f = fract(row), j = fract(u / .8 + .5 * mod(floor(row), 2.)), fine = 1. - smoothstep(.25, .6, max(fwidth(row), fwidth(u / .8)));
      float t = .80 + .26 * smoothstep(0., .45, f) - .10 * smoothstep(.75, 1., f); t *= 1. - .14 * (1. - smoothstep(0., .16, min(j, 1. - j)));
      col *= mix(1., t, fine); col *= 1.03 - .06 * smoothstep(0., 4., v); col *= 1. - .10 * uWet;
      col = mix(col, snowC * mix(1., .95 + .05 * t, fine), uSnow * .94 * smoothstep(.4, .65, vUp));
    } else if (vKind > 14.5) {                                              // pływalnia: szklana ściana między białymi pasami
      float top = vWall.z, L = vWall.w, n = max(1., floor(L / 2.2)), cw = L / n, bx = abs(fract(u / cw + n * .5) - .5) * cw;
      col *= mix(vec3(.86, .88, .94), vec3(1.02), smoothstep(0., 3., v));
      float y0 = .7, y1 = top - .9, gl = smoothstep(cw * .5 - .07 + eu, cw * .5 - .07 - eu, bx) * smoothstep(y0 - ev, y0 + ev, v) * smoothstep(y1 + ev, y1 - ev, v) * step(abs(u), L * .5 - .9);
      vec3 g = mix(vec3(.16, .46, .66), vec3(.62, .88, .98), smoothstep(y0, y1, v)); g += .14 * smoothstep(.07, .02, abs(fract((u + v) * .16) - .4));
      g = mix(g, vec3(.20, .62, .80), .6 * smoothstep(2.2, .7, v)); g = mix(g, vec3(.9, .94, .97), smoothstep(.05 + ev, .05 - ev, abs(v - (y0 + (y1 - y0) * .62))));
      float seen = smoothstep(y0 - .12 - ev, y0 - .12 + ev, v) * smoothstep(y1 + .12 + ev, y1 + .12 - ev, v) * step(abs(u), L * .5 - .8);
      col = mix(col, vec3(.106, .243, .424), seen); col = mix(col, g, gl); glow = vec3(.45, .85, 1.) * gl * uNight * .55;
    } else if (vKind > 7.5 && vKind < 8.5 || vKind > 13.5) {                                // witryna sklepu
      float L = vWall.w, H = vWall.z, big = step(9., L), n = max(2., floor(L / 1.55 + .5)), cw = L / n;
      float dc = big > .5 ? 0. : -L * .5 + .95, dw = big > .5 ? 1.35 : .55, x = u + L * .5, bi = floor(x / cw), bx = abs(fract(x / cw) - .5) * cw, dd = abs(u - dc), rb = h1(vec3(bi, vId, 5.));
      #define BX(cx, hx, y, y0, y1) (smoothstep(hx + eu, hx - eu, cx) * smoothstep(y0 - ev, y0 + ev, y) * smoothstep(y1 + ev, y1 - ev, y))
      vec3 brand = vTint, frame = vec3(.24, .27, .34), warm = vec3(1., .93, .80);
      // wnętrze: jasna ściana, regały z kolorowym towarem, lampy pod sufitem
      vec3 ins = mix(vec3(.62, .58, .54), warm * .92, smoothstep(.4, H, v));
      vec2 sh = vec2(floor(x / .22), floor((v - .35) / .42)); float hp = h1(vec3(sh, vId)), fy = fract((v - .35) / .42);
      vec3 goods = .5 + .5 * cos(6.28 * (hp + vec3(0., .33, .67))); float sf = 1. - smoothstep(.12, .35, eu);
      ins = mix(ins, mix(vec3(.72, .62, .52), mix(vec3(.80, .74, .66), mix(vec3(dot(goods, vec3(.33))), goods, .75) * .7 + .24, step(.18, fy) * step(fy, .55 + .4 * hp) * step(.12, fract(x / .22))), sf), step(.35, v) * step(v, 2.03) * step(.25, rb) * step(vKind, 9.));
      if (vKind > 13.5) { ins = mix(ins, vec3(.40, .62, .38), smoothstep(.02, -.02, length(vec2((bx - .1) * 1.3, v - 1.15)) - .34) * step(.5, rb)); ins = mix(ins, vec3(.70, .52, .38), BX(abs(bx - .1), .16, v, .4, .85) * step(.5, rb)); ins = mix(ins, vec3(.98, .97, .94), .75 * step(2.05, v) * step(.3, fract(v / .11))); } // rośliny i żaluzje
      ins = mix(ins, vec3(1.), BX(abs(fract(x / 2.4) - .5) * 2.4, .7, v, H - .42, H - .32));
      vec3 glass = mix(ins, vec3(.60, .84, .98), .34 * (1. - uNight)); glass += .16 * (1. - uNight) * smoothstep(.10, .04, abs(fract((x + v * .8) / 3.1) - .3)) + .10 * (1. - uNight) * smoothstep(.04, .02, abs(fract((x + v * .8) / 3.1) - .45));
      float win = BX(bx, cw * .5 - .06, v, .42, H - .16) * (1. - step(2.35, v) * step(v, 2.43));
      col = mix(vec3(.86, .87, .90), frame, step(.42, v)); col = mix(col, brand, BX(0., 1., v, .06, .34));
      col = mix(col, glass, win); float lit = win;
      if (rb > mix(.72, .86, big) && dd > dw + .5) { float ps = BX(bx, min(.42, cw * .32), v, .85, 2.0); col = mix(col, mix(vec3(.99), brand, step(1.45, v)), ps); col = mix(col, vec3(1.), BX(bx, .24, v, 1.62, 1.72)); lit *= 1. - ps * .8; }
      float dr = BX(dd, dw + .1, v, .04, 2.42); col = mix(col, vec3(.93, .94, .96), dr); lit *= 1. - dr;
      float leaf = big > .5 ? abs(dd - dw * .5) : dd, lw = big > .5 ? dw * .5 - .05 : dw - .07, dg = BX(leaf, lw, v, .14, 2.3);
      col = mix(col, mix(glass, ins, .4), dg); lit += dg; col = mix(col, brand, BX(leaf, lw, v, 1.18, 1.30));   // pas na szybie
      col = mix(col, vec3(.35, .37, .42), BX(abs(dd - (big > .5 ? .14 : dw - .2)), .03, v, .85, 1.7));
      col *= mix(.72, 1., smoothstep(0., .35, H - v)); glow = ins * lit * uNight * .6; if (uNight > .3) col *= mix(1., .45, lit);
    } else if (vKind > 8.5 && vKind < 9.5) {                                // markiza w pasy
      col = mix(vec3(.98, .97, .94), vTint, smoothstep(.25 - eu, .25 + eu, abs(fract(u / .8) - .5))); col = mix(col, snowC, uSnow * .7 * smoothstep(.5, .8, vUp));
    } else if (vKind > 12.5) {                                              // blacha na rąbek
      float f = abs(fract(u / .62) - .5), fine = 1. - smoothstep(.2, .5, fwidth(u / .62)); col *= mix(1., .95 + .16 * smoothstep(.42, .47, f) - .14 * smoothstep(.36, .41, f) * (1. - smoothstep(.41, .43, f)), fine);
      col = mix(col, snowC, uSnow * .94 * smoothstep(.4, .65, vUp));
    } else if (vKind > 9.5) {                                               // kościoły i szkoła
      float top = vWall.z, L = vWall.w, mdl = step(11.5, vKind);
      if (vKind < 10.5 || mdl > .5) {
        float hh1 = fract(sin(dot(floor(vec2(u / .5 + .5 * mod(floor(v / .28), 2.), v / .28)), vec2(12.99, 78.23))) * 43758.5);
        float fineB = 1. - smoothstep(.15, .4, eu);
        if (mdl > .5) col *= mix(1., .92 + .12 * hh1, fineB); else col = mix(col, vec3(.62, .60, .58) * (.85 + .3 * hh1), smoothstep(1.0 + ev, 1.0 - ev, v)); // kamienna podmurówka
        col *= mix(vec3(.86, .85, .90), vec3(1.03), smoothstep(0., 4., v)); col *= mix(vec3(.76, .77, .88), vec3(1.), smoothstep(.1, 1., top - v));
        float n = max(1., floor(L / (mdl > .5 ? 1.9 : 3.4))), cell = L / n, uc = (floor(u / cell + n * .5) + .5 - n * .5) * cell, du = abs(u - uc);
        float hw = mdl > .5 ? .34 : .55, y0 = top > 9. ? top - 3.6 : max(1.5, top * .3), y1 = min(top - .8, mdl > .5 ? top - .7 : y0 + 3.4);
        if (L > 2.4 && y1 - y0 > 1.) {
          float ar = mdl > .5 ? 0. : (hw - sqrt(max(hw * hw - du * du, 0.))) * 1.25, w0 = BX(du, hw + .16, v, y0 - .16, y1 + .16 - ar), w1 = BX(du, hw, v, y0, y1 - ar);
          col = mix(col, vec3(.97, .95, .90), w0);
          vec3 st = .5 + .5 * cos(6.28 * (h1(vec3(floor((u - uc) / .28), floor(v / .45), 3.)) * .8 + vec3(.55, .25, .05))); st = mix(vec3(.25, .42, .66), st, .6);
          float lead = max(smoothstep(.05, .02, abs(fract((u - uc) / .28) - .0)), smoothstep(.08, .03, fract(v / .45))); st = mix(st, vec3(.18, .19, .24), lead * fineB * .7);
          col = mix(col, st, w1); glow = (st * .7 + vec3(.35, .22, .08)) * w1 * uNight * .8;
        }
      } else {                                                              // szkoła: szerokie okna i barwne pasy
        col *= mix(vec3(.88), vec3(1.03), smoothstep(0., 3., v)); col = mix(vec3(.46, .52, .62), col, smoothstep(.5 - ev, .5 + ev, v));
        float fl = floor((v - .2) / 3.3), a = v - .2 - fl * 3.3, n = max(1., floor((L - .4) / 2.4)), cell = L / n, ci = floor(u / cell + n * .5), uc = (ci + .5 - n * .5) * cell, du = abs(u - uc);
        if (L > 3. && fl >= 0. && fl * 3.3 + 3.1 < top) {
          vec3 pc = h1(vec3(ci, fl, vId)) < .34 ? vec3(.98, .70, .22) : h1(vec3(ci, fl, vId)) < .67 ? vec3(.36, .68, .92) : vec3(.52, .78, .42);
          col = mix(col, pc, BX(du, cell * .5 - .12, a, .35, .85)); col = mix(col, vec3(.98), BX(du, cell * .5 - .12, a, .85, 2.75));
          float gl = BX(du, cell * .5 - .24, a, .97, 2.63), bar = max(smoothstep(.04 + eu, .04 - eu, abs(du - cell * .17)), smoothstep(.04 + ev, .04 - ev, abs(a - 2.1)));
          vec3 g = mix(vec3(.20, .48, .78), vec3(.58, .85, .99), smoothstep(.9, 2.6, a)); g += .15 * smoothstep(.08, .02, abs(fract((u + a) * .45) - .4));
          float on = step(h1(vec3(vId, ci, fl + 7.)), .3) * uNight; g = mix(g, vec3(.5, .34, .16), on);
          col = mix(col, mix(g, vec3(.97), bar), gl); glow = vec3(1., .86, .62) * on * gl * (1. - bar);
        }
      }
    } else if (vKind > 6.5) {                                               // dach płaski
      float g = min(smoothstep(0., .12, fract(u / 4.)), smoothstep(0., .12, fract(v / 4.))); col *= .93 + .07 * g; col = mix(col, snowC, uSnow * .94);
    } else if (vKind > 3.5 && vKind < 4.5) { col = mix(col, snowC, uSnow * .5);
    } else if (vKind < 5.5) {
      float top = vWall.z, L = vWall.w, big = step(abs(vKind - 2.), .5) + step(4.5, vKind);
      col *= mix(vec3(.84, .84, .90), vec3(1.04), smoothstep(0., 3.5, v));  // cień przy ziemi
      col = mix(col * vec3(.72, .70, .76), col, smoothstep(.42 - ev, .42 + ev, v));
      col *= mix(vec3(.74, .76, .88), vec3(1.), smoothstep(.15, 1.1, top - v)); // miękki cień pod okapem
      if (big < .5 && L > 2.2) {
        float n = max(1., floor((L - .5) / 2.7)), cell = L / n, cu = floor(u / cell + n * .5) + .5 - n * .5, uc = cu * cell;
        float fl = floor(v / 2.8), vb = fl * 2.8 + .95, t = top + vSlope * (uc - u), r = h1(vec3(cu * 7. + L, fl * 13., vId)), du = abs(u - uc);
        bool door = vKind > 2.5 && fl < .5 && abs(cu - (mod(n, 2.) < .5 ? .5 : 0.)) < .1;
        #define BOX(cx, hx, y, y0, y1) (smoothstep(hx + eu, hx - eu, cx) * smoothstep(y0 - ev, y0 + ev, y) * smoothstep(y1 + ev, y1 - ev, y))
        if (door) {
          vec3 dc = mix(vec3(.50, .24, .12), (.5 + .5 * cos(6.28 * (h1(vec3(vId, 3., 1.)) + vec3(0., .33, .67)))) * vec3(.7, .5, .6), step(.5, h1(vec3(vId, 9., 2.))));
          col = mix(col, vec3(.95, .94, .90), BOX(du, .76, v, 0., 2.45)); col = mix(col, dc * (.85 + .2 * smoothstep(0., 2., v)), BOX(du, .58, v, .1, 2.26));
          float gl = BOX(du, .32, v, 1.4, 1.98); col = mix(col, vec3(.55, .82, .97), gl); glow = vec3(1., .72, .34) * uNight * gl;
          col = mix(col, vec3(1., .85, .3), BOX(abs(u - uc - .42), .06, v, 1.05, 1.2)); col = mix(col, vec3(.66, .66, .70), BOX(du, 1., v, -1., .2));
        } else if (fl >= 0. && min(t, t - abs(vSlope) * .7) > vb + 1.75 && r > .1) {
          float a = v - vb;
          col *= 1. - .22 * smoothstep(1.05, .75, du) * smoothstep(-.45, -.1, a) * smoothstep(1.7, 1.45, a);
          col = mix(col, vec3(.98), BOX(du, .80, a, -.12, 1.40)); col = mix(col, vec3(.80, .80, .86), BOX(du, .88, a, -.2, -.06));
          float gl = BOX(du, .66, a, .03, 1.27); vec3 g = mix(vec3(.16, .42, .74), vec3(.50, .80, .98), smoothstep(0., 1.2, a)); g = mix(g, vec3(.90, .97, 1.), smoothstep(.09, .03, abs(fract((u - uc + a) * .7 + .1) - .4)) * .6);
          float on = step(h1(vec3(vId, cu + L, fl + 3.)), .5) * uNight; g = mix(g, vec3(.45, .28, .12), on);
          float bar = max(smoothstep(.035 + eu, .035 - eu, du), smoothstep(.035 + ev, .035 - ev, abs(a - .70))); g = mix(g, vec3(.97), bar);
          col = mix(col, g, gl); glow = mix(vec3(1., .62, .24), vec3(1., .80, .48), r) * on * gl * (1. - bar * .7);
          if (r > .8 && fl > .5) { float b = BOX(du, .74, a, -.42, .02); col = mix(col, a < -.22 ? vec3(.60, .30, .18) : mix(vec3(.30, .62, .28), vec3(.96, .32, .42), smoothstep(.45, .6, vnb(vec2(u * 7., v * 7.)))), b); }
        }
      } else if (vKind > 4.5 && L > 2.) {                                   // brama garażowa
        float b = BOX(abs(u), min(1.35, L * .42), v, 0., min(2.15, top - .2)); col = mix(col, vec3(.86, .88, .92) * (.84 + .16 * smoothstep(0., .2, fract(v / .5))), b);
      }
    }
    if (abs(vId - uSel) < .5) { col = mix(col, vec3(1., .82, .2), .55); glow += vec3(.25, .16, .0); }
    diffuseColor.rgb = col;`)
    .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += glow * 1.5;');
};
const bmesh = new THREE.Mesh(bg, bmat);
bmesh.scale.setScalar(1 / 16); bmesh.castShadow = bmesh.receiveShadow = true; bmesh.frustumCulled = false; scene.add(bmesh);
bg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

// ---------- szyldy: prawdziwe nazwy z OSM ----------
await Promise.all(['700 40px "Baloo 2"', '700 14px Nunito'].map(f => document.fonts.load(f, 'AaŁłąęśżźćńó'))).catch(() => {});
{
  const all = items.flatMap(b => b.signs || []), list = all.filter(s => !s[10]), rows = Math.ceil(list.length / 2), cv = document.createElement('canvas'); cv.width = 1024; cv.height = 64 * rows; const x = cv.getContext('2d'), pos = [], uv = [], nor = [];
  list.forEach(([txt, bg, fg, px, py, pz, nx, nz, w, h], i) => {
    const cx = (i & 1) * 512, cy = (i >> 1) * 64, lw = 64 * w / h; x.save(); x.beginPath(); x.rect(cx, cy, 512, 64); x.clip(); x.fillStyle = bg; x.fillRect(cx, cy, 512, 64);
    x.translate(cx + 256, cy + 35); x.scale(512 / lw, 1); let s = 50; x.font = `700 ${s}px ${FONT}`; const tw = x.measureText(txt).width; s = Math.min(s, s * (lw - 14) / tw); x.font = `700 ${s}px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = fg; x.fillText(txt, 0, 2); x.restore();
    const rx = nz * w / 2, rz = -nx * w / 2, u0 = (cx + 1) / 1024, u1 = (cx + 511) / 1024, v0 = 1 - (cy + 63) / cv.height, v1 = 1 - (cy + 1) / cv.height, P = [[-1, 0, u0, v0], [1, 0, u1, v0], [1, 1, u1, v1], [-1, 1, u0, v1]];
    for (const k of [0, 1, 2, 0, 2, 3]) { const [a, b, s1, t1] = P[k]; pos.push(px + rx * a, py + h * b, pz + rz * a); uv.push(s1, t1); nor.push(nx, 0, nz); }
  });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const m = new THREE.MeshLambertMaterial({ map: t }); m.onBeforeCompile = s => { Object.assign(s.uniforms, U); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight;').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * uNight * .75;'); };
  scene.add(new THREE.Mesh(g, m));
  for (const [, , , px, py, pz, nx, nz, w, h, file] of all.filter(s => s[10])) { // tablice z prawdziwym logo
    const lt = new THREE.TextureLoader().load(`logo/${file}.png`); lt.colorSpace = THREE.SRGBColorSpace; lt.anisotropy = 8;
    const lm = new THREE.MeshLambertMaterial({ map: lt }); lm.onBeforeCompile = s => { Object.assign(s.uniforms, U); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight;').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * uNight * .32;'); };
    const q = new THREE.Mesh(new THREE.PlaneGeometry(w, h), lm); q.position.set(px, py + h / 2, pz); q.rotation.y = Math.atan2(nx, nz); scene.add(q);
  }
}

// ---------- znaki jako tabliczki zwrócone do widza ----------
const quad = new THREE.PlaneGeometry(1, 1).translate(0, .5, 0);
const inst = (n, sets) => { const g = new THREE.InstancedBufferGeometry(); g.index = quad.index; g.setAttribute('position', quad.attributes.position); g.setAttribute('uv', quad.attributes.uv); for (const [k, a, s] of sets) g.setAttribute(k, new THREE.InstancedBufferAttribute(a, s)); g.instanceCount = n; return g; };
const spriteMat = (tex, cols) => new THREE.ShaderMaterial({ transparent: true,
  uniforms: { ...U, tA: { value: tex }, uCols: { value: cols } },
  vertexShader: `attribute vec4 at; attribute vec3 kd; uniform vec3 uRight; uniform float uCols, uSz; varying vec2 vUv;
    void main(){ float S = max(6., uSz); vec3 p = at.xyz + uRight * position.x * S + vec3(0., position.y * S * 1.3, 0.); vUv = vec2((kd.x + uv.x) / uCols, uv.y); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
  fragmentShader: `uniform sampler2D tA; uniform vec3 uLight; varying vec2 vUv; void main(){ vec4 c = texture2D(tA, vUv); if (c.a < .05) discard; gl_FragColor = vec4(c.rgb * max(uLight, vec3(.75)), c.a); }`,
});

// ---------- drzewa: pełne bryły, prostsze z daleka ----------
const trees = (() => {
  const td = new Int16Array(trbin), n = td.length / 4, T0 = { leaf: [], pine: [], bush: [] };
  for (let i = 0; i < n; i++) {
    const x = td[i * 4] / 10, z = td[i * 4 + 1] / 10, hh = td[i * 4 + 3], h = Math.abs(hh) / 10, r = vhash(td[i * 4], td[i * 4 + 1]);
    const k = hh < 0 ? (r < .5 ? 4 : 5) : h < 4 ? 6 : r > .965 ? 7 : h > 15 && r < .5 ? 3 : (r * 9 | 0) % 3;
    const H1 = k === 6 ? Math.max(h * .8, 1.3) : h * 1.12, w = k === 6 ? H1 * 1.5 : k === 3 ? Math.min(H1 * .55, 9) : k > 3 && k < 6 ? Math.min(H1 * .52, 8) : Math.min(H1 * .85, 12);
    T0[k === 6 ? 'bush' : k === 4 || k === 5 ? 'pine' : 'leaf'].push([x, ground(x, z) - .1, z, w, H1, r * 40, k, .9 + .2 * ((r * 97) % 1)]);
  }
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = s => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float leaf, sh; varying float vLf, vSh, vUp; varying vec3 vP; uniform float uT, uWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLf = leaf; vSh = sh; vec4 wp = instanceMatrix * vec4(position, 1.); vP = wp.xyz; vUp = normal.y;
        transformed.xz += sin(uT * 1.5 + wp.x * .11 + wp.z * .07 + position.y * 2.) * .014 * uWind * position.y;`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
        varying float vLf, vSh, vUp; varying vec3 vP; uniform float uSnow, uNight;
        float n3(vec3 p){ return .5 + .5 * sin(p.x * 2.3 + sin(p.y * 2.9 + p.z)) * sin(p.y * 2.7 + sin(p.z * 2.1)) * sin(p.z * 2.5 + sin(p.x * 1.9)); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 lf = diffuseColor.rgb; float q = smoothstep(.35, .65, n3(vP * 1.35)), s = vSh + (q - .5) * .28;
        lf *= mix(vec3(.50, .66, .72), vec3(1.), smoothstep(0., .55, s)); lf = mix(lf, lf * 1.22 + vec3(.05, .06, .0), smoothstep(.62, 1., s));
        diffuseColor.rgb = vLf > .5 ? lf : vec3(.36, .22, .13) * (.8 + .5 * vP.y * 0. + .3 * q);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.90, .95, 1.), uSnow * (vLf > .5 ? smoothstep(.15, .6, vUp + (q - .5) * .5) : .35 * smoothstep(.0, .5, vUp)));`);
  };
  const m = {}, cols = treeCol.map(a => a.map(c => new THREE.Color(c))), o = new THREE.Object3D(), c = new THREE.Color(); let key = '';
  for (const t in T0) { const q = new THREE.InstancedMesh(treeGeo[2][t], mat, T0[t].length); q.setColorAt(0, c); q.frustumCulled = false; q.receiveShadow = true; scene.add(q); m[t] = q; }
  // placki cienia z daleka, gdzie drzewa nie rzucają prawdziwego
  const all = Object.values(T0).flat(), at = new Float32Array(all.length * 4); all.forEach((a, i) => at.set([a[0], a[1] + .35, a[2], a[3]], i * 4));
  const sm = new THREE.Mesh(inst(all.length, [['at', at, 4]]), new THREE.ShaderMaterial({ depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -30, side: THREE.DoubleSide,
    vertexShader: 'attribute vec4 at; varying vec2 vQ; void main(){ vQ = vec2(position.x, position.y - .5) * 2.; vec3 p = at.xyz + vec3(vQ.x * at.w * .55 + at.w * .15, 0., vQ.y * at.w * .5); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }',
    fragmentShader: 'varying vec2 vQ; void main(){ float a = smoothstep(1., .5, length(vQ)); gl_FragColor = vec4(mix(vec3(1.), vec3(.55, .66, .74), a), 1.); }' }));
  sm.frustumCulled = false; sm.renderOrder = -5; scene.add(sm);
  return { season: 1, update(x, z, r, mpp) { // tylko drzewa w kadrze; reszta nie obciąża karty
    const lod = mpp < .17 ? 0 : mpp < .75 ? 1 : 2, g = r / 5, sx = Math.round(x / g) * g, sz = Math.round(z / g) * g, R = lod === 2 ? 1e9 : r * 1.1, k = [lod, this.season, lod === 2 ? 0 : [sx, sz, Math.round(Math.log(r) * 6)]].join();
    if (k === key) return false; key = k;
    for (const t in T0) {
      const q = m[t]; let i = 0; q.geometry = treeGeo[lod][t === 'leaf' && this.season === 3 ? 'bare' : t]; q.castShadow = lod < 2;
      for (const a of T0[t]) { if ((a[0] - sx) ** 2 + (a[2] - sz) ** 2 > R * R) continue; o.position.set(a[0], a[1], a[2]); o.rotation.y = a[5]; o.scale.set(a[3], a[4], a[3]); o.updateMatrix(); q.setMatrixAt(i, o.matrix); q.setColorAt(i, c.copy(cols[this.season][a[6]]).multiplyScalar(a[7])); i++; }
      q.count = i; q.instanceMatrix.needsUpdate = true; q.instanceColor.needsUpdate = true;
    }
    sm.visible = lod === 2; return true;
  } };
})();

// ---------- ogrodzenia i słupy ----------
{
  const dummy = new THREE.Object3D(), tint = new THREE.Color(), bars = { wall: ['#d6cdbf', 1.6], retaining_wall: ['#bdb3a6', 1], hedge: ['#4fa850', 1.5] }, seg = [];
  for (const [k, pts] of meta.fences) if (bars[k]) for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(L / 6), f = t => [a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n];
    for (let j = 0; j < n; j++) seg.push([k, f(j), f(j + 1)]);
  }
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), seg.length);
  seg.forEach(([k, a, b], i) => {
    const [c, h] = bars[k], ya = ground(...a), yb = ground(...b), L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    dummy.position.set((a[0] + b[0]) / 2, (ya + yb) / 2 + h / 2 - .1, (a[1] + b[1]) / 2); dummy.scale.set(L, h, k === 'hedge' ? 1.2 : .25);
    dummy.rotation.set(0, -Math.atan2(b[1] - a[1], b[0] - a[0]), Math.atan2(yb - ya, L), 'YZX'); dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix); m.setColorAt(i, tint.set(c));
  });
  m.receiveShadow = true; m.frustumCulled = false; scene.add(m);
  dummy.rotation.set(0, 0, 0, 'XYZ');
  const PH = { pole: 8.5, tower: 27, lamp: 6 }, pm = new THREE.InstancedMesh(new THREE.CylinderGeometry(.5, 1, 1, 4), new THREE.MeshLambertMaterial(), meta.poles.length);
  meta.poles.forEach(([k, x, z], i) => { const h = PH[k], w = k === 'tower' ? 2.2 : .4; dummy.position.set(x, ground(x, z) + h / 2, z); dummy.scale.set(w, h, w); dummy.updateMatrix(); pm.setMatrixAt(i, dummy.matrix); pm.setColorAt(i, tint.set(k === 'tower' ? '#a9b4c4' : '#9a8066')); });
  pm.frustumCulled = false; scene.add(pm);
  const lp = [];
  for (const [k, pts] of meta.lines) for (let i = 1; i < pts.length; i++) {
    const h = PH[k === 'line' ? 'tower' : 'pole'] - .5, [a, b] = [pts[i - 1], pts[i]], sag = k === 'line' ? 5 : 1.2, ga = ground(...a), gb = ground(...b);
    const p = t => [a[0] + (b[0] - a[0]) * t, ga * (1 - t) + gb * t + h - sag * 4 * t * (1 - t), a[1] + (b[1] - a[1]) * t];
    for (let j = 0; j < 8; j++) lp.push(...p(j / 8), ...p((j + 1) / 8));
  }
  scene.add(new THREE.LineSegments(geo(lp), new THREE.LineBasicMaterial({ color: '#3c4a66', transparent: true, opacity: .4 })));
}

// umowne ogrodzenia panelowe: pionowy pasek na odcinek, a pręty i słupki rysuje karta
const panels = (() => {
  const A = [], B = [];
  const real = meta.fences.filter(f => f[0] === 'fence').map(([, p]) => p.flatMap(([x, z], i) => i ? [Math.round(x * 10) - Math.round(p[i - 1][0] * 10), Math.round(z * 10) - Math.round(p[i - 1][1] * 10)] : [Math.round(x * 10), Math.round(z * 10)])); // płoty z OpenStreetMap w tym samym stylu
  for (const q of [...yards, ...real]) {
    let x = q[0] / 10, z = q[1] / 10, run = 0, all = 0; for (let i = 2; i < q.length; i += 2) all += Math.hypot(q[i], q[i + 1]) / 10;
    for (let i = 2; i < q.length; i += 2) {
      const dx = q[i] / 10, dz = q[i + 1] / 10, L = Math.hypot(dx, dz), n = Math.ceil(L / 7);
      for (let j = 0; j < n; j++) { const a = j / n, b = (j + 1) / n, x0 = x + dx * a, z0 = z + dz * a, x1 = x + dx * b, z1 = z + dz * b; A.push(x0, ground(x0, z0), z0, run + L * a); B.push(x1, ground(x1, z1), z1, all); }
      x += dx; z += dz; run += L;
    }
  }
  const m = new THREE.Mesh(inst(A.length / 4, [['a', new Float32Array(A), 4], ['b', new Float32Array(B), 4]]), new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `attribute vec4 a, b; varying vec3 vP; uniform float uPx; void main(){ vP = vec3(mix(a.w, a.w + distance(a.xz, b.xz), uv.x), uv.y * 1.35, b.w); vec3 p = mix(a.xyz, b.xyz, uv.x); p.y += vP.y; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
    fragmentShader: `uniform vec3 uLight; uniform float uSnow; varying vec3 vP;
      float bar(float d, float w, float e){ return clamp((w - d) / max(e, .001) + .5, 0., 1.) * min(1., 2. * w / max(e, .001)); }
      void main(){ float u = vP.x, v = vP.y, eu = fwidth(u), ev = fwidth(v), n = max(1., floor(vP.z / 2.5 + .5)), s = vP.z / n;
        float post = bar(abs(mod(u + s * .5, s) - s * .5), max(.045, min(eu * .55, .12)), eu);
        float wire = bar(abs(fract(u / .16) - .5) * .16, .012, eu), rail = max(bar(abs(v - 1.2), max(.03, min(ev * .6, .1)), ev), max(bar(abs(v - .68), .02, ev), bar(abs(v - .14), max(.03, min(ev * .5, .08)), ev)));
        float mesh = max(max(wire, .3 * smoothstep(.04, .12, eu)), rail) * step(.1, v) * step(v, 1.24), al = max(post, mesh); if (al < .02) discard;
        vec3 c = mix(vec3(.13, .16, .19), vec3(.85, .9, .98), uSnow * step(1.3, v) * .8); gl_FragColor = vec4(c * max(uLight, vec3(.3)), al * .9); }` }));
  m.frustumCulled = false; m.renderOrder = 5; scene.add(m); return m;
})();

// ---------- pojazdy ----------
const boxes = list => { const pos = [], nor = [], part = []; for (const e of list) { const [x, y, z, w, h, d, p] = e.length > 2 ? e : [0, 0, 0, 0, 0, 0, e[1]], g = e.length > 2 ? new THREE.BoxGeometry(w, h, d).translate(x, y, z).toNonIndexed() : e[0]; pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); for (let i = 0; i < g.attributes.position.count; i++) part.push(p); } const g = geo(pos); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('part', new THREE.Float32BufferAttribute(part, 1)); return g; };
// część: 0 nadwozie, 1 szyby, 2 koła, 3 światła przednie, 4 tylne, 5 jasny dach
const prof = (pts, width, bev) => { const s = new THREE.Shape(), n = pts.length, P = pts.map(p => new THREE.Vector2(...p)); // profil z boku, narożniki zaokrąglone
  for (let i = 0; i < n; i++) { const a = P[(i + n - 1) % n], b = P[i], c = P[(i + 1) % n], q = Math.min(.28, b.distanceTo(a) / 2.2, b.distanceTo(c) / 2.2), u = b.clone().lerp(a, q / b.distanceTo(a)), v = b.clone().lerp(c, q / b.distanceTo(c)); s[i ? 'lineTo' : 'moveTo'](u.x, u.y); s.quadraticCurveTo(b.x, b.y, v.x, v.y); }
  return new THREE.ExtrudeGeometry(s, { depth: width - 2 * bev, bevelThickness: bev, bevelSize: bev, bevelOffset: -bev, bevelSegments: 2, curveSegments: 3 }).translate(0, 0, -width / 2 + bev); };
const wheel = (x, z, r) => [new THREE.CylinderGeometry(r, r, .3, 12).rotateX(Math.PI / 2).translate(x, r, z).toNonIndexed(), 2];
const CAR = boxes([[prof([[-2.1, .35], [2.1, .35], [2.15, .95], [1.1, 1.15], [-2.1, 1.15]], 1.9, .14), 0], [prof([[-1.75, 1.05], [1.05, 1.05], [.45, 1.72], [-1.45, 1.72]], 1.66, .12), 1], [prof([[-1.4, 1.62], [.42, 1.62], [.3, 1.84], [-1.25, 1.84]], 1.5, .08), 0],
  ...[1.3, -1.3].flatMap(x => [.86, -.86].map(z => wheel(x, z, .4))), [2.1, .78, .6, .12, .24, .4, 3], [2.1, .78, -.6, .12, .24, .4, 3], [-2.08, .85, .6, .12, .24, .4, 4], [-2.08, .85, -.6, .12, .24, .4, 4]]);
const BUS = boxes([[prof([[-6, .4], [6, .4], [6, 1.75], [-6, 1.75]], 2.7, .16), 0], [prof([[-5.95, 1.6], [5.95, 1.6], [5.8, 2.9], [-5.95, 2.9]], 2.6, .1), 1], [prof([[-6, 2.75], [5.85, 2.75], [5.7, 3.25], [-5.9, 3.25]], 2.7, .16), 5],
  ...[3.7, -3.2].flatMap(x => [1.24, -1.24].map(z => wheel(x, z, .52))), [6, .95, .85, .12, .3, .5, 3], [6, .95, -.85, .12, .3, .5, 3], [-6, .95, .85, .12, .3, .5, 4], [-6, .95, -.85, .12, .3, .5, 4], [-4.6, 2.3, 0, .3, 1.1, 2.64, 0], [-1.6, 2.3, 0, .25, 1.1, 2.64, 0], [1.8, 2.3, 0, .25, 1.1, 2.64, 0]]);
const vmat = new THREE.MeshLambertMaterial();
vmat.onBeforeCompile = s => {
  Object.assign(s.uniforms, U);
  s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float part; flat varying float vPart;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvPart = part;');
  s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight, uT; flat varying float vPart;')
    .replace('#include <color_fragment>', `#include <color_fragment>
      vec3 gl = vec3(0.); float p = floor(vPart + .5);
      if (p == 1.) diffuseColor.rgb = vec3(.20, .42, .66); else if (p == 2.) diffuseColor.rgb = vec3(.05, .05, .08);
      else if (p == 3.) { diffuseColor.rgb = vec3(1., .95, .7); gl = vec3(1., .9, .6) * uNight; } else if (p == 4.) { diffuseColor.rgb = vec3(.8, .06, .05); gl = vec3(.9, .05, .03) * uNight; } else if (p == 5.) diffuseColor.rgb = vec3(.95, .95, .93); else if (p == 6.) { diffuseColor.rgb = vec3(1., .6, .1); gl = vec3(1., .5, .05) * (.15 + .85 * step(.5, fract(uT * 1.6))); }`)
    .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += gl;');
};
const MAXC = 220, MAXB = 24, M4 = new THREE.Matrix4(), Q4 = new THREE.Quaternion(), V1 = new THREE.Vector3(), V2 = new THREE.Vector3(1, 1, 1), EU = new THREE.Euler(0, 0, 0, 'YZX');
const fleet = (g, n) => { const m = new THREE.InstancedMesh(g, vmat, n); m.setColorAt(0, new THREE.Color(1, 1, 1)); m.count = 0; m.frustumCulled = false; scene.add(m); return m; };
const carM = fleet(CAR, MAXC), busM = fleet(BUS, MAXB); carM.castShadow = busM.castShadow = false;
const beamG = (() => { const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(.5, 0, 0); return g; })();
const beams = new THREE.InstancedMesh(beamG, new THREE.ShaderMaterial({ uniforms: U, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -50,
  vertexShader: 'varying vec2 vU; void main(){ vU = vec2(position.x, position.z * 2.); gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.); }',
  fragmentShader: 'uniform float uNight; varying vec2 vU; void main(){ float a = step(abs(vU.y), .25 + .75 * vU.x) * (1. - vU.x); gl_FragColor = vec4(1., .85, .5, a * .42 * uNight); }' }), MAXC + MAXB + 2);
beams.frustumCulled = false; beams.renderOrder = -4; scene.add(beams);
let nBeam = 0;
function putVehicle(mesh, i, x, z, hd, len, scale = 1) {
  const c = Math.cos(hd), s = Math.sin(hd), l = len / 2, ya = ground(x - c * l, z - s * l), yb = ground(x + c * l, z + s * l);
  EU.set(0, -hd, Math.atan2(yb - ya, len)); Q4.setFromEuler(EU); V2.setScalar(scale);
  M4.compose(V1.set(x, (ya + yb) / 2 + .12, z), Q4, V2); mesh.setMatrixAt(i, M4);
  if (U.uNight.value > .05) { V2.set(11, 1, 6); M4.compose(V1.set(x + c * l, yb + .3, z + s * l), Q4, V2); beams.setMatrixAt(nBeam++, M4); }
}
const poly = pts => { const c = [0]; for (let i = 2; i < pts.length; i += 2) c.push(c[c.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1])); return { pts, c, L: c[c.length - 1] }; };
const along = (p, d) => { d = clamp(d, 0, p.L); let a = 0, b = p.c.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (p.c[m] <= d) a = m; else b = m; } const t = (d - p.c[a]) / Math.max(p.c[b] - p.c[a], 1e-6), i = a * 2, dx = p.pts[i + 2] - p.pts[i], dz = p.pts[i + 3] - p.pts[i + 1]; return [p.pts[i] + dx * t, p.pts[i + 1] + dz * t, Math.atan2(dz, dx)]; };

// symulacja aut: jazda prawą stroną, odstępy, zwalnianie przed skrzyżowaniem
const nodes = net.roads.nodes, edges = net.roads.edges.map(e => ({ a: e[0], b: e[1], v: e[2] / 3.6, one: e[3], ...poly(e[4]) }));
const outE = nodes.map(() => []);
edges.forEach((e, i) => { outE[e.a].push([i, 1]); if (!e.one) outE[e.b].push([i, -1]); });
const exits = nodes.map((n, i) => n[2] && outE[i].length ? i : -1).filter(i => i >= 0);
const COLORS = ['#e8443a', '#3b7be0', '#f5f5f2', '#2f3547', '#b8c0cc', '#f2b632', '#45a86a', '#8a5bd0', '#f5f5f2', '#6f7a8c'];
const weights = edges.map(e => e.L * e.v * e.v), wsum = weights.reduce((a, b) => a + b, 0);
const cars = [];
function spawn(anywhere) {
  let e, dir;
  if (anywhere) { let r = Math.random() * wsum, i = 0; while ((r -= weights[i]) > 0 && i < edges.length - 1) i++; e = i; dir = edges[i].one || Math.random() < .5 ? 1 : -1; }
  else { const n = exits[Math.random() * exits.length | 0]; [e, dir] = outE[n][Math.random() * outE[n].length | 0]; }
  return { e, dir, s: anywhere ? Math.random() * edges[e].L : 0, v: edges[e].v * .7, k: .8 + Math.random() * .35, c: Math.random() * COLORS.length | 0, hd: null };
}
const DAYC = [6, 4, 3, 3, 5, 18, 60, 120, 130, 95, 85, 88, 92, 98, 115, 145, 160, 150, 120, 90, 62, 42, 26, 13];
let showCars = true;
const tintC = new THREE.Color();
function stepCars(dt) {
  const h = state.sec / 3600, want = showCars ? Math.round(DAYC[h | 0] * (1 - h % 1) + DAYC[((h | 0) + 1) % 24] * (h % 1)) : 0;
  while (cars.length < want) cars.push(spawn(cars.length < want - 3 || !exits.length));
  if (cars.length > want) cars.length = want;
  const lanes = new Map();
  for (const c of cars) { const k = c.e * 2 + (c.dir > 0 ? 1 : 0); (lanes.get(k) || lanes.set(k, []).get(k)).push(c); }
  for (const l of lanes.values()) l.sort((a, b) => b.s - a.s).forEach((c, i) => { c.gap = i ? l[i - 1].s - c.s : 1e9; });
  if (waste) for (const t of waste.trucks) if (t.on) for (const c of lanes.get(t.e * 2 + (t.dir > 0 ? 1 : 0)) || []) if (t.s > c.s) c.gap = Math.min(c.gap, t.s - c.s - 5); // auta czekają za śmieciarką
  for (const c of cars) {
    const e = edges[c.e]; let v = e.v * c.k; const left = e.L - c.s, end = c.dir > 0 ? e.b : e.a;
    if (left < 16 && outE[end].length > 2) v = Math.min(v, 5 + left * .25);
    if (c.gap < 22) v = Math.min(v, Math.max(0, (c.gap - 7) * .7));
    v *= 1 - .15 * U.uWet.value - .25 * U.uSnow.value;
    c.v += clamp(v - c.v, -7 * dt, 2.5 * dt); c.s += c.v * dt;
    if (c.s >= e.L) {
      const opt = outE[end].filter(([i]) => i !== c.e);
      if (!opt.length) { if (nodes[end][2]) Object.assign(c, spawn(false)); else if (e.one) Object.assign(c, spawn(true)); else { c.dir = -c.dir; c.s = 0; } }
      else { let sum = 0; for (const [i] of opt) sum += edges[i].v ** 2; let r = Math.random() * sum, j = 0; while ((r -= edges[opt[j][0]].v ** 2) > 0 && j < opt.length - 1) j++; c.s -= e.L; [c.e, c.dir] = opt[j]; c.s = Math.min(c.s, edges[c.e].L); }
    }
  }
  cars.forEach((c, i) => {
    const e = edges[c.e]; let [x, z, a] = along(e, c.dir > 0 ? c.s : e.L - c.s); if (c.dir < 0) a += Math.PI;
    const o = e.v > 10 ? 1.7 : 1.15; const tx = x - Math.sin(a) * o, tz = z + Math.cos(a) * o;
    if (c.hd == null || Math.hypot(tx - c.x, tz - c.z) > 25) { c.hd = a; c.x = tx; c.z = tz; }
    const f = 1 - Math.exp(-dt * 9); c.x += (tx - c.x) * f; c.z += (tz - c.z) * f; c.hd += Math.atan2(Math.sin(a - c.hd), Math.cos(a - c.hd)) * f;
    putVehicle(carM, i, c.x, c.z, c.hd, 4.3, 1.12); carM.setColorAt(i, tintC.set(COLORS[c.c]));
  });
  carM.count = cars.length; carM.instanceMatrix.needsUpdate = true; carM.instanceColor.needsUpdate = true;
}

// ---------- autobusy ----------
const LINEC = { 222: '#e0533f', 225: '#2f8cff', 227: '#18a36b', 527: '#4b3fa8', 535: '#f08a1c' };
const bus = net.bus, pats = bus.patterns.map(p => ({ ...p, ...poly(p.pts) }));
const localDay = d => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
const runs = (svc, d) => { const [days, a, b, add, rem] = bus.services[svc], n = localDay(d); return add.includes(n) || (!rem.includes(n) && n >= a && n <= b && days[d.getDay()] === 1); };
const lineOf = new Map(); let tripDay = 0, tripsNow = [];
function tripsFor(date) { // także wczorajsze kursy po północy
  const n = localDay(date); if (n === tripDay) return tripsNow; tripDay = n;
  const y = new Date(date); y.setDate(y.getDate() - 1);
  tripsNow = bus.trips.flatMap(([p, s, t]) => [...(runs(s, date) ? [{ p, t, o: 0 }] : []), ...(runs(s, y) && t[t.length - 1] > 86400 ? [{ p, t, o: 86400 }] : [])]);
  return tripsNow;
}
const onMap = (x, z) => Math.abs(x) < W / 2 - 8 && Math.abs(z) < H / 2 - 8;
let liveBus = null, gpsLines = new Set(), badges = [];
function busesNow(date, sec) {
  const out = [];
  for (const { p, t, o } of tripsFor(date)) {
    const s = sec + o; if (s < t[0] || s > t[t.length - 1]) continue;
    const q = pats[p]; let i = 0; while (i < t.length - 2 && s >= t[i + 1]) i++;
    const dwell = Math.min(14, (t[i + 1] - t[i]) * .3), f = clamp((s - t[i] - dwell) / Math.max(t[i + 1] - t[i] - dwell, 1), 0, 1), e = f * f * (3 - 2 * f) * .35 + f * .65;
    const [x, z, a] = along(q, q.d[i] + (q.d[i + 1] - q.d[i]) * e);
    const bx = x - Math.sin(a) * 1.6, bz = z + Math.cos(a) * 1.6; if (onMap(bx, bz)) out.push({ line: q.line, to: q.to, x: bx, z: bz, a });
  }
  return out;
}
const toXZ = (lat, lon) => { // przybliżenie liniowe EPSG:2180 wokół Bezrzecza, dopasowane do przystanków
  const u = lat - 53.458, v = lon - 14.455; return [GEO[0] + GEO[1] * u + GEO[2] * v, GEO[3] + GEO[4] * u + GEO[5] * v];
};
const GEO = meta.geo;
function snapBus(b, o) { // GPS bywa obok jezdni, więc autobus stawiamy na trasie jego linii
  let best = null, low = 30;
  for (const q of pats) if (q.line === b.line) for (let d = 0; d <= q.L; d += 6) {
    const [x, z, a] = along(q, d), g = Math.hypot(x - b.tx, z - b.tz); if (g > 30) continue;
    const c = g + (Math.cos(a - b.a) < 0 ? 18 : 0) + (q.to === b.to ? 0 : 4) + (o?.q === q && d > o.d - 40 ? 0 : 5); if (c < low) { low = c; best = { q, td: d }; }
  }
  if (!best) return b; // objazd: zostaje pozycja z GPS
  return Object.assign(b, best, { d: o?.q === best.q && Math.abs(best.td - o.d) < 800 ? o.d : best.td });
}
async function pollBus() {
  if (!state.live) { liveBus = null; return; }
  try {
    const r = await fetch('https://www.zditm.szczecin.pl/api/v1/vehicles', { signal: AbortSignal.timeout(9000) }); if (!r.ok) throw 0;
    const old = new Map((liveBus || []).map(b => [b.id, b]));
    const all = (await r.json()).data.filter(v => LINEC[v.line_number]); gpsLines = new Set(all.map(v => v.line_number));
    liveBus = all.map(v => { const [x, z] = toXZ(v.latitude, v.longitude), o = old.get(v.vehicle_id); return snapBus({ id: v.vehicle_id, line: v.line_number, to: v.direction, late: v.punctuality, tx: x, tz: z, x: o ? o.x : x, z: o ? o.z : z, a: (v.bearing - 90) * Math.PI / 180 }, o); }).filter(b => onMap(b.tx, b.tz));
  } catch { liveBus = null; }
}
function drawBuses(dt) {
  let list;
  if (state.live && liveBus) { for (const b of liveBus) { const f = 1 - Math.exp(-dt * .35); if (b.q) { b.d += (b.td - b.d) * f; const [x, z, a] = along(b.q, b.d); b.x = x - Math.sin(a) * 1.6; b.z = z + Math.cos(a) * 1.6; b.a = a; } else { b.x += (b.tx - b.x) * f; b.z += (b.tz - b.z) * f; } } 
    list = [...liveBus, ...busesNow(state.date, state.sec).filter(b => !gpsLines.has(b.line)).map(b => ({ ...b, plan: true }))]; } // linie bez GPS: kurs z rozkładu
  else list = busesNow(state.date, state.sec);
  list = list.slice(0, MAXB);
  list.forEach((b, i) => { putVehicle(busM, i, b.x, b.z, b.a, 12, 1.05); busM.setColorAt(i, tintC.set(LINEC[b.line] || '#e0533f')); });
  busM.count = list.length; busM.instanceMatrix.needsUpdate = true; busM.instanceColor.needsUpdate = true; badges = list;
}
const routes = new THREE.Group(); routes.visible = false; scene.add(routes);
let routeW = 0;
function buildRoutes(w) { if (w === routeW) return; routeW = w; for (const m of routes.children) { m.geometry.dispose(); m.material.dispose(); } routes.clear();
Object.keys(LINEC).forEach((l, i) => { // linie obok siebie, bo często jadą tą samą ulicą
  const a = [], seen = new Set(), drawn = new Set(), o = (i - 2) * w * 1.1;
  const cell = (x, z) => (Math.round(x / 14) + 500) * 2000 + Math.round(z / 14) + 500;
  for (const p of pats) if (p.line === l) {
    const key = p.s.slice().sort().join(); if (seen.has(key)) continue; seen.add(key);
    const fresh = []; let r = []; const flush = () => { if (r.length > 2) ribbon(a, r, w, .3); r = []; };
    for (let d = 0; d < p.L; d += 5) { // drugi kierunek rysujemy tylko tam, gdzie jedzie inną ulicą
      const [x, z, h] = along(p, d); let dup = !onMap(x, z);
      for (let u = -1; u < 2 && !dup; u++) for (let v = -1; v < 2; v++) if (drawn.has(cell(x + u * 14, z + v * 14))) { dup = true; break; }
      if (dup) { flush(); continue; }
      fresh.push(cell(x, z)); const c = Math.cos(h), n = Math.sin(h), k = c + n < 0 ? -o : o; r.push(x - n * k, z + c * k);
    }
    flush(); for (const c of fresh) drawn.add(c);
  }
  const m = new THREE.Mesh(geo(a), flat({ color: LINEC[l], opacity: .92 })); m.renderOrder = -7; m.frustumCulled = false; routes.add(m);
}); }

// ---------- wywóz odpadów: pojemniki przed domami i śmieciarka ----------
const BINC = { 'Zmieszane': '#6B747D', 'BIO': '#8a6238', 'Papier': '#239CD9', 'Tworzywo sztuczne': '#F8C931', 'Szkło': '#3CA349' }, BINO = Object.keys(BINC);
const taper = (w0, w1, h, d0, d1, y) => { const g = new THREE.BoxGeometry(1, h, 1).toNonIndexed(), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const t = p.getY(i) > 0; p.setX(i, p.getX(i) * (t ? w1 : w0)); p.setZ(i, p.getZ(i) * (t ? d1 : d0)); p.setY(i, p.getY(i) + h / 2 + y); } g.computeVertexNormals(); return g; };
const BIN = boxes([[taper(.46, .6, .92, .46, .62, .1), 0], [taper(.68, .6, .14, .72, .6, 1.02), 0], [0, 1.03, -.36, .56, .08, .1, 2], [.24, .13, -.26, .12, .26, .26, 2], [-.24, .13, -.26, .12, .26, .26, 2]]);
const TRUCK = boxes([[prof([[2.3, .55], [4.6, .55], [4.6, 1.9], [4.25, 3], [2.3, 3]], 2.4, .14), 5], [prof([[3.1, 1.75], [4.68, 1.75], [4.36, 2.72], [3.1, 2.72]], 2.46, .06), 1],
  [prof([[-3.6, .8], [2.1, .8], [2.1, 3.35], [-3, 3.35]], 2.5, .16), 0], [prof([[-4.7, .7], [-3.5, .7], [-3, 3.2], [-4.1, 2.5]], 2.3, .1), 2], [0, .62, 0, 8.4, .3, 1.5, 2],
  ...[3.4, -1.6, -2.75].flatMap(x => [1.12, -1.12].map(z => wheel(x, z, .52))), [4.62, .95, .8, .12, .28, .45, 3], [4.62, .95, -.8, .12, .28, .45, 3], [-4.72, 1, .9, .12, .28, .3, 4], [-4.72, 1, -.9, .12, .28, .3, 4], [3.1, 3.1, .5, .3, .22, .3, 6], [3.1, 3.1, -.5, .3, .22, .3, 6]]);
const waste = (() => {
  if (!trash || !trash.pojemniki.length) return null;
  const T0 = 7 * 3600, V = 6.5, STOP = 6, GAP = 1200, stopsOn = new Map(), bins = trash.pojemniki.map(([x, z, a, g, big, e, s]) => ({ x, z, a, g, big, e, s, y: ground(x, z), t: 1e9 }));
  for (const b of bins) (stopsOn.get(b.e) || stopsOn.set(b.e, []).get(b.e)).push(b);
  const legs = []; let t = 0; // odcinki trasy: [początek, koniec, krawędź, od, do, kierunek]
  for (const [e, dir] of trash.trasa) {
    const E = edges[e], l = stopsOn.get(e) || []; stopsOn.delete(e); let at = 0; l.sort((a, b) => dir * (a.s - b.s));
    const go = d => { if (d > at + .01) { const n = (d - at) / Math.min(V, E.v); legs.push([t, t + n, e, at, d, dir]); t += n; at = d; } };
    for (let i = 0; i < l.length;) { const p = dir > 0 ? l[i].s : E.L - l[i].s; go(clamp(p, 0, E.L)); while (i < l.length && (dir > 0 ? l[i].s : E.L - l[i].s) < p + 9) l[i++].t = t + STOP * .7; legs.push([t, t + STOP, e, at, at, dir]); t += STOP; }
    go(E.L);
  }
  const total = t; for (const b of bins) b.t = Math.min(b.t, total);
  const binM = fleet(BIN, bins.length * 2), trM = fleet(TRUCK, 2); binM.castShadow = trM.castShadow = false;
  const at = sec => { let a = 0, b = legs.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (legs[m][0] <= sec) a = m; else b = m - 1; } const [t0, t1, e, d0, d1, dir] = legs[a], d = d0 + (d1 - d0) * clamp((sec - t0) / Math.max(t1 - t0, .01), 0, 1), E = edges[e]; let [x, z, h] = along(E, dir > 0 ? d : E.L - d); if (dir < 0) h += Math.PI; return [x - Math.sin(h) * 1.2, z + Math.cos(h) * 1.2, h, e, dir, d]; };
  return { bins, binM, trM, T0, GAP, total, at, trucks: [{}, {}], key: '', left: 0, badges: [], day: null, follow: false, end: T0 + total };
})();
const isoDay = (d, n = 0) => { const q = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12); return `${q.getFullYear()}-${String(q.getMonth() + 1).padStart(2, '0')}-${String(q.getDate()).padStart(2, '0')}`; };
const kindsOn = (day, g) => (trash.grupy[g][1][day] || []).filter(k => BINC[k]).sort((a, b) => BINO.indexOf(a) - BINO.indexOf(b));
const kindsAll = day => BINO.filter(k => trash.grupy.some((_, g) => kindsOn(day, g).includes(k)));
function wasteNow() { // jaki dzień pokazać i ile sekund trwa już objazd (ujemne: pojemniki czekają)
  const today = isoDay(new Date()), sec = state.sec - waste.T0;
  if (waste.day) return waste.day === today || !state.live ? { day: waste.day, sec } : { day: waste.day, sec: -1 };
  if (state.sec >= 17 * 3600) return { day: isoDay(new Date(), 1), sec: -1 };
  return { day: today, sec };
}
function drawWaste(dt) {
  if (!waste) return; const { day, sec } = wasteNow(), kinds = kindsAll(day), W0 = waste, done = kinds.map((_, k) => sec - k * W0.GAP);
  const size = Math.pow(1.3, Math.round(Math.log(clamp(view.mpp * 9, 1.15, 14)) / Math.log(1.3))), key = [day, size, ...done.map(s => s < 0 ? -1 : s / 2 | 0)].join();
  if (key !== W0.key) {
    W0.key = key; let n = 0; W0.left = 0;
    for (const b of W0.bins) {
      const own = kindsOn(day, b.g).filter(k => done[kinds.indexOf(k)] < b.t); if (own.length) W0.left++;
      own.forEach((k, i) => { const o = (i - (own.length - 1) / 2) * .8 * size, c = Math.cos(b.a), s = Math.sin(b.a); EU.set(0, -b.a, 0); Q4.setFromEuler(EU); V2.setScalar(size * (b.big ? 1.35 : 1)); M4.compose(V1.set(b.x + c * o, b.y + .05, b.z + s * o), Q4, V2); W0.binM.setMatrixAt(n, M4); W0.binM.setColorAt(n++, tintC.set(BINC[k])); });
    }
    W0.binM.count = n; W0.binM.instanceMatrix.needsUpdate = true; if (W0.binM.instanceColor) W0.binM.instanceColor.needsUpdate = true; wasteText();
  }
  let m = 0; W0.badges = []; for (const c of W0.trucks) c.on = false;
  kinds.forEach((k, i) => {
    const s = done[i], c = W0.trucks[i]; if (!c || s < 0 || s > W0.total) return;
    const [x, z, h, e, dir, d] = W0.at(s); Object.assign(c, { on: true, e, dir, s: d }); if (c.x == null || Math.hypot(x - c.x, z - c.z) > 30) Object.assign(c, { x, z, h });
    const f = 1 - Math.exp(-dt * 5); c.x += (x - c.x) * f; c.z += (z - c.z) * f; c.h += Math.atan2(Math.sin(h - c.h), Math.cos(h - c.h)) * f;
    putVehicle(W0.trM, m, c.x, c.z, c.h, 9, clamp(view.mpp * 5, 1.05, 3)); W0.trM.setColorAt(m++, tintC.set(BINC[k])); W0.badges.push({ x: c.x, z: c.z, lab: k, color: BINC[k], dark: k === 'Tworzywo sztuczne' });
  });
  W0.trM.count = m; W0.trM.instanceMatrix.needsUpdate = true; if (m) W0.trM.instanceColor.needsUpdate = true;
  if (W0.follow) { if (m) { goal.x = view.x = W0.trucks[0].x; goal.z = view.z = W0.trucks[0].z; wake(); } else setFollow(false); }
  if (W0.ride && !m) setRide(false); // koniec objazdu
}
const dayName = (d, long) => new Date(d + 'T12:00').toLocaleDateString('pl-PL', { weekday: long ? 'long' : 'short', day: 'numeric', month: long ? 'long' : 'short' });
function setFollow(on) { waste.follow = on; $('wGo').setAttribute('aria-pressed', on); $('wGo').textContent = on ? 'Jedziesz ze śmieciarką' : 'Jedź ze śmieciarką'; if (on) setRide(true); $('rideB').hidden = on; }
// na telefonie w czasie jazdy zostaje sam pasek; przesunięcie mapy tylko odczepia kamerę
function setRide(on) { waste.ride = on; document.body.classList.toggle('ride', on); if (on) { closeCard(); foldOwn(true); } }
function wasteDays() { const today = isoDay(new Date()), all = [...new Set(trash.grupy.flatMap(g => Object.keys(g[1])))].filter(d => d >= today).sort(); return { today, tomorrow: isoDay(new Date(), 1), next: all.filter(d => kindsAll(d).length) }; }
function wasteText() {
  if (!waste.day) return; const { today, tomorrow, next } = wasteDays(), d = waste.day, kinds = kindsAll(d), box = $('wKinds'); box.textContent = '';
  const rel = d === today ? 'Dziś' : d === tomorrow ? 'Jutro' : ''; box.append(el('b', (rel ? rel + ', ' : '') + dayName(d, true)));
  for (const k of kinds) { const p = el('p'), i = el('i'); i.style.background = BINC[k]; p.append(i, k); box.append(p); }
  const later = next.find(q => q > d), streetsN = trash.grupy.filter((_, g) => kindsOn(d, g).length).reduce((n, g) => n + g[0].length, 0), sec = wasteNow().sec, fin = sec > waste.total + (kinds.length - 1) * waste.GAP;
  $('wInfo').textContent = !kinds.length ? 'Tego dnia nic nie odbierają.' + (later ? ` Najbliższy odbiór: ${dayName(later)}, ${kindsAll(later).join(' i ')}.` : '') : fin ? 'Objazd zakończony.' : sec < 0 ? `Pojemniki czekają przed ${nf.format(waste.left)} budynkami na ${streetsN} ulicach.` : `Zostało ${nf.format(waste.left)} z ${nf.format(waste.bins.length)} budynków.`;
  $('rideT').textContent = `${kinds.join(' i ')}: zostało ${nf.format(waste.left)} z ${nf.format(waste.bins.length)}`;
  $('wGo').hidden = !kinds.length || (fin && state.live && d === today);
  document.querySelectorAll('#wDays button').forEach(b => b.setAttribute('aria-pressed', b.dataset.d === d));
}
function wasteOpen(on) {
  $('tW').setAttribute('aria-pressed', on); $('bins').hidden = !on; waste.key = ''; setFollow(false); setRide(false); if (on) foldOwn(true);
  if (!on) { waste.day = null; return wake(); }
  const { today, tomorrow, next } = wasteDays(), box = $('wDays'); box.textContent = '';
  const add = (d, a, b) => { const q = el('button', a); q.dataset.d = d; if (b) q.append(el('small', b)); const dots = el('span'); for (const k of kindsAll(d)) { const i = el('i'); i.style.background = BINC[k]; dots.append(i); } q.append(dots); q.setAttribute('aria-label', `${a} ${b || ''}: ${kindsAll(d).join(' i ') || 'brak odbioru'}`); box.append(q); };
  add(today, 'Dziś', dayName(today).replace(/^\S+ /, '')); add(tomorrow, 'Jutro', dayName(tomorrow).replace(/^\S+ /, ''));
  for (const d of next.filter(d => d > tomorrow).slice(0, 4)) add(d, dayName(d).split(' ')[0].replace(/[.,]+$/, ''), dayName(d).replace(/^\S+ /, ''));
  const live = next[0] === today && state.sec > waste.end + waste.GAP ? next[1] : next[0]; waste.day = live || tomorrow; wasteText(); wake();
}
if (waste) {
  $('tW').onclick = () => { const on = $('bins').hidden; if (on && pf.on) $('tP').click(); wasteOpen(on); };
  $('wDays').onclick = e => { const b = e.target.closest('button'); if (b) { waste.day = b.dataset.d; waste.key = ''; setFollow(false); setRide(false); wasteText(); wake(); } };
  $('wX').onclick = () => wasteOpen(false);
  $('rideI').onclick = () => zoomAt(.6); $('rideO').onclick = () => zoomAt(1 / .6); $('rideB').onclick = () => { goal.mpp = Math.min(goal.mpp, .15); setFollow(true); wake(); };
  $('rideX').onclick = () => { const back = waste.wasLive; wasteOpen(false); if (back && !state.live) document.querySelector('#mode [data-m=live]').click(); };
  $('wGo').onclick = () => {
    if (waste.follow) { setRide(false); return setFollow(false); }
    waste.wasLive = state.live; const { sec } = wasteNow(); if (sec < 0 || sec > waste.total) { if (state.live) document.querySelector('#mode [data-m=own]').click(); state.sec = waste.T0 + 5400; apply(); waste.key = ''; }
    waste.trucks.forEach(c => { c.x = null; }); drawWaste(0); goal.mpp = Math.min(goal.mpp, .075); setFollow(true); wake();
  };
} else $('tW').hidden = true;

// ---------- znaki: przystanki i place budowy ----------
const signC = document.createElement('canvas'); signC.width = 512; signC.height = 128;
{ const x = signC.getContext('2d'), P = (c, a, b, w, h, r) => { x.fillStyle = c; x.beginPath(); x.roundRect(a, b, w, h, r); x.fill(); };
  [['#2f7be8', '#5da2ff'], ['#2f8cff', '#74b6ff'], ['#a45cf0', '#c99aff'], ['#ff9d1c', '#ffc266']].forEach(([c, l], i) => { const o = i * 128;
    P('#ffffff', o + 57, 70, 14, 58, 6); P(i ? '#b98a5c' : '#9aa5b6', o + 60, 72, 8, 54, 4); P('#ffffff', o + 14, 4, 100, 80, 24);
    const g = x.createLinearGradient(0, 10, 0, 78); g.addColorStop(0, l); g.addColorStop(1, c); P(g, o + 20, 10, 88, 68, 18);
    if (i) { x.fillStyle = '#fff'; x.beginPath(); x.moveTo(o + 64, 20); x.lineTo(o + 94, 44); x.lineTo(o + 34, 44); x.fill(); P('#fff', o + 42, 42, 44, 26, 4); P(c, o + 57, 50, 14, 18, 3); }
    else { P('#fff', o + 34, 22, 60, 38, 9); P(c, o + 40, 29, 48, 14, 4); P('#fff', o + 40, 58, 11, 10, 4); P('#fff', o + 77, 58, 11, 10, 4); P(c, o + 41, 49, 8, 5, 2); P(c, o + 79, 49, 8, 5, 2); } }); }
const signT = new THREE.CanvasTexture(signC); signT.colorSpace = THREE.SRGBColorSpace; signT.anisotropy = 4;
const stops = Object.values(bus.stops).map(([n, x, z, code, lines]) => ({ n, x, z, code, lines }));
const signs = arr => { const at = new Float32Array(arr.length * 4), kd = new Float32Array(arr.length * 3); arr.forEach((s, i) => { at.set([s.x, ground(s.x, s.z), s.z, 1], i * 4); kd.set([s.k, 1, 0], i * 3); });
  const m = new THREE.Mesh(inst(arr.length, [['at', at, 4], ['kd', kd, 3]]), spriteMat(signT, 4)); m.material.uniforms.uSz = sz; m.frustumCulled = false; m.renderOrder = 5; scene.add(m); return m; };
const sz = { value: 7 };
signs(stops.map(s => ({ ...s, k: 0 })));

// ---------- pozwolenia ----------
const PC = { wydane: '#2f8cff', zgloszenie: '#b26bff', w_toku: '#ff9d1c' }, PK = { wydane: 1, zgloszenie: 2, w_toku: 3 };
const pf = { on: false, from: 2024, infra: false }; let pMeshes = [], pShown = [];
const caseYear = c => +(c.b || c.a).slice(0, 4);
const casesOf = p => p.c.map(i => permits.cases[i]).filter(c => caseYear(c) >= pf.from && (pf.infra || !c.infra));
function buildPermits() {
  for (const m of pMeshes) { scene.remove(m); m.geometry.dispose(); m.material.dispose(); } pMeshes = [];
  pShown = permits.parcels.map(p => ({ p, cs: casesOf(p) })).filter(o => o.cs.length);
  for (const o of pShown) o.s = o.cs.some(c => c.s === 'w_toku') ? 'w_toku' : o.cs.some(c => c.s === 'wydane') ? 'wydane' : 'zgloszenie';
  orderSolids?.();
  if (pf.on) {
    for (const s in PC) {
      const fill = [], line = [];
      for (const { p, s: q } of pShown) if (q === s) {
        const c = []; for (let i = 0; i < p.g.length - 2; i += 2) c.push(new THREE.Vector2(p.g[i], p.g[i + 1]));
        for (const t of THREE.ShapeUtils.triangulateShape(c, [])) for (const i of t) fill.push(c[i].x, ground(c[i].x, c[i].y) + .35, c[i].y);
        ribbon(line, p.g, 1, .4);
      }
      if (fill.length) { const a = lay(fill, PC[s], -7, .42), b = lay(line, PC[s], -6, 1); a.material.depthTest = false; pMeshes.push(a, b); }
    }
    if (pShown.length) pMeshes.push(signs(pShown.map(o => ({ x: o.p.at[0], z: o.p.at[1], k: PK[o.s] }))));
  }
  const n = new Set(pShown.flatMap(o => o.cs)).size;
  $('pcount').textContent = `${nf.format(n)} spraw na ${nf.format(pShown.length)} działkach`;
  $('fromL').textContent = pf.from; wake();
}
$('pend').textContent = permits.pending ? '' : '(brak danych)'; if (!permits.pending) $('pend').className = 'm'; $('why').hidden = permits.pending;

// ---------- obraz końcowy: poświata, mgiełka w oddali, opady ----------
const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType) });
const b1 = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }), b2 = b1.clone();
const VS = 'varying vec2 vUv; void main(){ vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }';
const blur = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { tC: { value: null }, uD: { value: new THREE.Vector2() }, uTh: { value: 0 } }, vertexShader: VS,
  fragmentShader: `uniform sampler2D tC; uniform vec2 uD; uniform float uTh; varying vec2 vUv;
    vec3 g(vec2 o){ vec3 c = texture2D(tC, vUv + o).rgb; return uTh > 0. ? c * smoothstep(uTh, uTh + .5, max(c.r, max(c.g, c.b))) : c; }
    void main(){ vec3 c = g(vec2(0.)) * .2; c += (g(uD * 1.4) + g(-uD * 1.4)) * .17; c += (g(uD * 3.3) + g(-uD * 3.3)) * .12; c += (g(uD * 5.2) + g(-uD * 5.2)) * .07; c += (g(uD * 7.1) + g(-uD * 7.1)) * .04; gl_FragColor = vec4(min(c, vec3(4.)), 1.); }` });
const post = new THREE.ShaderMaterial({
  uniforms: { ...U, tC: { value: rt.texture }, tB: { value: b2.texture }, tD: { value: rt.depthTexture }, uNF: { value: new THREE.Vector3() }, uHaze: { value: new THREE.Color() }, uS: { value: 1 }, uRain: { value: 0 }, uFlake: { value: 0 }, uFog: { value: 0 }, uPan: { value: new THREE.Vector2() }, uGlow: { value: new THREE.Color(0, 0, 0) } }, depthTest: false, depthWrite: false, vertexShader: VS,
  fragmentShader: `uniform sampler2D tC, tB, tD; uniform vec3 uNF, uHaze; uniform vec3 uGlow; uniform float uS, uRain, uFlake, uFog, uT, uNight; uniform vec2 uPan; varying vec2 vUv;
    float h2(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.13 + p.y); }
    void main(){
      vec3 c = texture2D(tC, vUv).rgb; float d = texture2D(tD, vUv).r, z = uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x));
      if (d < 1.) c = mix(c, uHaze, smoothstep(1.02, 1.75, z / uNF.z) * .55);
      c *= 1. + uGlow; c += texture2D(tB, vUv).rgb * mix(.35, .9, uNight);
      if (uFog > 0.) c = mix(c, uHaze, uFog);
      vec2 f = gl_FragCoord.xy / uS;
      if (uRain > 0.) for (int i = 0; i < 2; i++) { float k = float(i), sp = 620. + k * 220.; vec2 q = f + uPan * (.6 + k * .3) + vec2(-f.y * .16, 0.); q.y += uT * sp; vec2 g = vec2(13. + k * 7., 120. + k * 50.); q.y += h2(vec2(floor(q.x / g.x), k)) * 700.; vec2 id = floor(q / g), m = mod(q, g); float l = 20. + k * 10.; if (h2(id + k * 17.) < uRain) c = mix(c, vec3(.80, .90, 1.), smoothstep(1.2, .3, abs(m.x - 2.)) * smoothstep(0., l, m.y) * step(m.y, l) * .42); }
      if (uFlake > 0.) for (int i = 0; i < 3; i++) { float k = float(i); vec2 q = f + uPan * (.5 + k * .25); q.y += uT * (42. + k * 24.); q.x += sin(uT * .9 + k * 2. + q.y * .015) * 14.; vec2 g = vec2(52. - k * 6.), id = floor(q / g), m = mod(q, g); float r = 1.3 + k * .9; vec2 o = vec2(h2(id), h2(id + 9.)) * (g - 8.) + 4.; if (h2(id + k * 31.) < uFlake) c = mix(c, vec3(1.), smoothstep(r + .8, r - .6, length(m - o)) * .92); }
      c = max(mix(vec3(dot(c, vec3(.3, .6, .1))), c, 1.10), 0.);
      gl_FragColor = vec4(c, 1.);
      #include <colorspace_fragment>
    }` });
const postScene = new THREE.Scene(), postCam = new THREE.Camera(), postQ = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), post); postQ.frustumCulled = false; postScene.add(postQ);
const pass = (m, to) => { postQ.material = m; renderer.setRenderTarget(to); renderer.render(postScene, postCam); };
function finish() {
  blur.uniforms.tC.value = rt.texture; blur.uniforms.uTh.value = .95; blur.uniforms.uD.value.set(1 / b1.width, 0); pass(blur, b1);
  blur.uniforms.tC.value = b1.texture; blur.uniforms.uTh.value = 0; blur.uniforms.uD.value.set(0, 1 / b1.height); pass(blur, b2); pass(post, null);
}

// ---------- widok ----------
const start = new URLSearchParams(location.hash.slice(1)), num = (k, d) => start.has(k) && isFinite(+start.get(k)) ? +start.get(k) : d;
// bez zapisanego widoku: centrum przy Górnej, między kościołem a basenem
const view = { x: num('x', 250), z: num('z', 14), mpp: num('m', clamp(75 / innerWidth, .08, .14)), az: num('a', .62), tilt: .8 }, goal = { ...view };
const HOME = () => ({ x: -10, z: 40, mpp: Math.max(2700 / innerWidth, 2300 / innerHeight), az: .62 });
const MINM = .04, MAXM = 4, MAXPX = 4.6e6; let sharp = 2, dirty = 3, quality = 2, vw = 1, vh = 1, lastShadow = '';
function wake() { dirty = Math.max(dirty, 2); }
const over = $('over'), ox = over.getContext('2d');
function resize() {
  const dpr = devicePixelRatio || 1, q = Math.min(dpr, quality, Math.max(1, Math.sqrt(MAXPX / (innerWidth * innerHeight)))); sharp = q;
  vw = Math.ceil(innerWidth * q); vh = Math.ceil(innerHeight * q); post.uniforms.uS.value = q; b1.setSize(vw >> 2, vh >> 2); b2.setSize(vw >> 2, vh >> 2);
  renderer.setPixelRatio(1); renderer.setSize(vw, vh, false); rt.setSize(vw, vh);
  over.width = innerWidth * dpr; over.height = innerHeight * dpr; ox.setTransform(dpr, 0, 0, dpr, 0, 0); wake();
}
addEventListener('resize', resize); resize();
let treeRev = 0;
const right = new THREE.Vector3(), upv = new THREE.Vector3(), dir = new THREE.Vector3(), tgt = new THREE.Vector3(), sunDir = new THREE.Vector3(0, 1, 0);
function place() {
  const { x, z, mpp, az } = view, tilt = view.tilt = .76 - .2 * clamp(Math.log(.13 / mpp) / Math.log(2.6), 0, 1) + .22 * clamp(Math.log(mpp / .12) / Math.log(20), 0, 1); // z bliska niżej, z daleka bardziej z góry
  dir.set(Math.sin(az) * Math.cos(tilt), Math.sin(tilt), Math.cos(az) * Math.cos(tilt)); right.set(Math.cos(az), 0, -Math.sin(az)); upv.crossVectors(dir, right);
  tgt.set(x, ground(x, z), z); const D = mpp * innerHeight / 2 / Math.tan(FOV * Math.PI / 360);
  cam.aspect = innerWidth / innerHeight; cam.near = D * .25; cam.far = D * 3 + 400; cam.position.copy(tgt).addScaledVector(dir, D); cam.up.set(0, 1, 0); cam.lookAt(tgt); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  U.uRight.value.copy(right); U.uPx.value = mpp * .7; sz.value = Math.min(mpp * 40, 90); post.uniforms.uNF.value.set(cam.near, cam.far, D); post.uniforms.uPan.value.set(tgt.dot(right) / mpp, tgt.dot(upv) / mpp);
  const r = Math.min(Math.hypot(innerWidth, innerHeight / Math.sin(tilt)) / 2 * mpp * 1.32 + 40, 2400), R = Math.pow(1.25, Math.ceil(Math.log(r) / Math.log(1.25))), g = R / 12, sx = Math.round(x / g) * g, sy = Math.round(z / g) * g;
  const key = [R.toFixed(1), sx.toFixed(1), sy.toFixed(1), sunDir.x.toFixed(3), sunDir.y.toFixed(3), trees.update(x, z, r, mpp) ? ++treeRev : treeRev].join();
  if (key !== lastShadow) { lastShadow = key; const sc = sun.shadow.camera; sun.target.position.set(sx, 45, sy); sun.position.copy(sun.target.position).addScaledVector(sunDir, 2600); sc.left = sc.bottom = -R * 1.05; sc.right = sc.top = R * 1.05; sc.near = 50; sc.far = 5200; sc.updateProjectionMatrix(); sun.shadow.normalBias = Math.max(.12, R / 2048 * 1.3); sun.shadow.radius = 2.5; renderer.shadowMap.needsUpdate = true; }
}
const gray = new THREE.Raycaster(), gv = new THREE.Vector2();
const toGround = (px, py) => { gray.setFromCamera(gv.set(px / innerWidth * 2 - 1, 1 - py / innerHeight * 2), cam); const { origin: o, direction: d } = gray.ray, t = (ground(view.x, view.z) - o.y) / Math.min(d.y, -.05); return [o.x + d.x * t, o.z + d.z * t]; };
const clampGoal = () => { goal.x = clamp(goal.x, -W / 2 + 100, W / 2 - 100); goal.z = clamp(goal.z, -H / 2 + 100, H / 2 - 100); goal.mpp = clamp(goal.mpp, MINM, MAXM); wake(); };
const zoomAt = (f, px = innerWidth / 2, py = innerHeight / 2) => { const [gx, gz] = toGround(px, py), n = clamp(goal.mpp * f, MINM, MAXM), k = n / view.mpp; goal.x = gx + (view.x - gx) * k; goal.z = gz + (view.z - gz) * k; goal.mpp = n; clampGoal(); };
const ptr = new Map(); let moved = 0;
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); if (ptr.size === 1) moved = 0; canvas.classList.add('drag'); });
canvas.addEventListener('pointermove', e => {
  const p = ptr.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; moved += Math.abs(dx) + Math.abs(dy);
  if (waste?.follow && ptr.size === 1 && moved > 8 && !(e.buttons & 2 || e.shiftKey)) setFollow(false); // stuknięcie, zbliżanie i obrót nie przerywają jazdy
  if (ptr.size === 2) {
    const o = [...ptr].find(([id]) => id !== e.pointerId)[1], d0 = Math.hypot(p[0] - o[0], p[1] - o[1]), d1 = Math.hypot(e.clientX - o[0], e.clientY - o[1]);
    const a0 = Math.atan2(p[1] - o[1], p[0] - o[0]), a1 = Math.atan2(e.clientY - o[1], e.clientX - o[0]);
    zoomAt(d0 / Math.max(d1, 1), (e.clientX + o[0]) / 2, (e.clientY + o[1]) / 2); goal.az += Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0)); Object.assign(view, { x: goal.x, z: goal.z, mpp: goal.mpp, az: goal.az }); place();
  } else if (e.buttons & 2 || e.shiftKey) { goal.az -= dx * .006; view.az = goal.az; }
  else { const [ax, az] = toGround(p[0], p[1]), [bx, bz] = toGround(e.clientX, e.clientY); goal.x = view.x + ax - bx; goal.z = view.z + az - bz; clampGoal(); view.x = goal.x; view.z = goal.z; }
  p[0] = e.clientX; p[1] = e.clientY; wake();
});
const lift = e => { if (!ptr.delete(e.pointerId)) return; if (!ptr.size) canvas.classList.remove('drag'); if (e.type === 'pointerup' && moved < 6 && e.button === 0) pick(e.clientX, e.clientY); };
canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', lift);
canvas.addEventListener('wheel', e => { e.preventDefault(); zoomAt(Math.exp(clamp(e.deltaY, -60, 60) * .006), e.clientX, e.clientY); }, { passive: false });
const turn = s => { goal.az += s * Math.PI / 4; wake(); }, home = () => { Object.assign(goal, HOME()); clampGoal(); };
$('rl').onclick = () => turn(-1); $('rr').onclick = () => turn(1); $('zi').onclick = () => zoomAt(.6); $('zo').onclick = () => zoomAt(1 / .6); $('home').onclick = home;
addEventListener('keydown', e => {
  if (e.target.matches('input') || $('about').open || e.metaKey || e.ctrlKey) return;
  const s = 90 * view.mpp, c = Math.cos(view.az), n = Math.sin(view.az), go = (r, f) => { goal.x += (r * c - f * n) * s; goal.z += (-r * n - f * c) * s; clampGoal(); };
  const k = { ArrowLeft: () => go(-1, 0), ArrowRight: () => go(1, 0), ArrowUp: () => go(0, 1), ArrowDown: () => go(0, -1), q: () => turn(-1), e: () => turn(1), '+': () => zoomAt(.6), '=': () => zoomAt(.6), '-': () => zoomAt(1 / .6), 0: home, n: () => $('tN').click(), Escape: closeCard }[e.key];
  if (k) { k(); e.preventDefault(); }
});

// domy, drzewa i płoty przed ziemią: karta nie liczy wtedy ziemi, którą i tak zasłaniają
const solids = scene.children.filter(o => o.isMesh && (o === bmesh || o.isInstancedMesh && o.material.isMeshLambertMaterial) && o.renderOrder === 0);
const orderSolids = () => { for (const o of solids) o.renderOrder = pf.on ? 0 : -20; }; // pola pozwoleń nie sprawdzają głębi, więc muszą być pod domami
orderSolids();

// ---------- czas, światło, pogoda ----------
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const state = { live: true, sec: 0, date: new Date(), season: 1, wx: 'sun', real: null };
const DAY = [118, 190, 285, 15];
function sunAt(day, minutes) {
  const B = 2 * Math.PI * (day - 81) / 364, eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B), dst = day > 87 && day < 300 ? 2 : 1, solar = minutes - dst * 60 + LON * 4 + eot;
  const ha = (solar / 4 - 180) * Math.PI / 180, dec = 23.45 * Math.PI / 180 * Math.sin(B), la = LAT * Math.PI / 180, el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  return { el, e: -Math.cos(dec) * Math.sin(ha), n: Math.cos(la) * Math.sin(dec) - Math.sin(la) * Math.cos(dec) * Math.cos(ha), u: Math.sin(el) };
}
const mix = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), clamp(t, 0, 1));
const doy = d => Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 0)) / 864e5);
const seasonOf = d => { const n = doy(d); return n < 60 || n > 334 ? 3 : n < 152 ? 0 : n < 244 ? 1 : 2; };
// kody WMO -> opis i natężenie efektów
const WMO = c => c === 0 ? ['bezchmurnie', 0, 0, 0] : c <= 2 ? ['częściowe zachmurzenie', 0, 0, 0] : c === 3 ? ['pochmurno', 0, 0, 0] : c <= 48 ? ['mgła', 0, 0, .38] : c <= 57 ? ['mżawka', .22, 0, .06] : c <= 67 ? ['deszcz', c === 61 ? .35 : c === 63 ? .55 : .8, 0, .08] : c <= 77 ? ['śnieg', 0, c === 71 ? .4 : .75, .08] : c <= 82 ? ['przelotny deszcz', .55, 0, .05] : c <= 86 ? ['przelotny śnieg', 0, .6, .06] : ['burza', .9, 0, .12];
const OWN = { sun: [0, 0, 0, .15], cloud: [0, 0, .03, .95], rain: [.6, 0, .08, 1], snow: [0, .65, .07, .9] };
let painted = '';
function apply() {
  const s = sunAt(state.live ? doy(state.date) : DAY[state.season], state.sec / 60), deg = s.el * 180 / Math.PI, day = clamp((deg + 3) / 9, 0, 1);
  const [rain, flake, fog, cloud] = state.live ? (state.real ? [state.real.rain, state.real.flake, state.real.fog, state.real.cloud] : [0, 0, 0, .3]) : OWN[state.wx];
  const snow = state.live ? (state.real && (state.real.depth > .005 || state.real.flake > .5) ? 1 : 0) : state.season === 3 && state.wx !== 'rain' || state.wx === 'snow' ? 1 : 0;
  const season = state.live ? seasonOf(state.date) : state.season, key = season + '/' + snow;
  if (key !== painted) { painted = key; tiles.image.data.set(makeTiles(season)); tiles.needsUpdate = true; trees.season = season; }
  const overcast = clamp((cloud - .55) / .45, 0, 1);
  if (deg > -3) sunDir.set(s.e, Math.max(s.u, .55), -s.n).normalize(); else sunDir.set(-.45, .8, .35).normalize();
  sun.color.copy(day > 0 ? mix('#ff9a56', '#fff6e2', (deg - 1) / 9) : new THREE.Color('#9db4f0')); sun.intensity = (day > 0 ? .7 + 1.45 * day : 1.25) * (1 - .62 * overcast);
  sky.color.copy(mix('#7f95d8', '#e9f2ff', day)); sky.groundColor.copy(mix('#4d5a94', '#b9b7c8', day)); sky.intensity = 2.2 - .45 * day + (.05 + .35 * overcast) * day;
  U.uNight.value = 1 - clamp((deg + 1) / 6, 0, 1); U.uSnow.value = snow; U.uWet.value = rain > 0 ? 1 : 0; U.uCloud.value = cloud > .2 && cloud < .97 && day > .3 ? 1 : 0; U.uWind.value = state.live && state.real ? clamp(state.real.wind / 18, .2, 1.8) : .7;
  U.uLight.value.copy(sky.color).multiplyScalar(sky.intensity * .235).add(sun.color.clone().multiplyScalar(sun.intensity * .275));
  post.uniforms.uRain.value = rain; post.uniforms.uFlake.value = flake; post.uniforms.uFog.value = fog;
  scene.background = mix('#18224a', snow ? '#c4d6ea' : '#a4d4ee', day); post.uniforms.uHaze.value.copy(mix('#1c2854', overcast > .5 ? '#b4c2d0' : '#b8dcf4', day));
  const hm = `${String(state.sec / 3600 | 0).padStart(2, '0')}:${String(state.sec / 60 % 60 | 0).padStart(2, '0')}`;
  $('clock').textContent = hm; $('time').value = state.sec / 60 | 0;
  const w = state.real;
  const folded = document.body.classList.contains('folded'); $('fold').hidden = state.live; $('fold').textContent = folded ? 'Zmień porę i pogodę' : 'Zwiń'; $('fold').setAttribute('aria-expanded', !folded);
  $('wx').textContent = !state.live ? (folded ? `${hm} · autobusy według rozkładu` : 'Autobusy według rozkładu na dziś') : `${hm} · ` + (w ? `${nf.format(Math.round(w.t))}°C, ${w.d}, wiatr ${Math.round(w.wind)} km/h` : 'pogoda niedostępna');
  document.querySelectorAll('#season button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.s === state.season));
  document.querySelectorAll('#weather button').forEach(b => b.setAttribute('aria-pressed', b.dataset.w === state.wx));
  document.querySelectorAll('#mode button').forEach(b => b.setAttribute('aria-pressed', (b.dataset.m === 'live') === state.live));
  $('own').hidden = state.live; nyText(); wake();
}
async function pollWeather() {
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=53.46&longitude=14.45&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m,snow_depth&timezone=Europe%2FWarsaw`, { signal: AbortSignal.timeout(9000) }); if (!r.ok) throw 0;
    const c = (await r.json()).current, [d, rain, flake, fog] = WMO(c.weather_code);
    state.real = { t: c.temperature_2m, d, rain, flake, fog, cloud: c.cloud_cover / 100, wind: c.wind_speed_10m, depth: c.snow_depth || 0 };
  } catch { state.real = null; }
  apply();
}
function foldOwn(on) { document.body.classList.toggle('folded', on); apply(); }
$('fold').onclick = () => foldOwn(!document.body.classList.contains('folded'));
function clockLive() { const n = new Date(); state.date = n; state.sec = n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds() + n.getMilliseconds() / 1000; }
$('mode').onclick = e => { const b = e.target.closest('button'); if (!b) return; state.live = b.dataset.m === 'live'; document.body.classList.remove('folded'); if (state.live) { clockLive(); pollWeather(); pollBus(); } else { state.season = seasonOf(new Date()); state.wx = state.season === 3 ? 'cloud' : 'sun'; if (state.sec < 25200 || state.sec > 61200) state.sec = 43200; } apply(); };
$('season').onclick = e => { const b = e.target.closest('button'); if (b) { state.season = +b.dataset.s; apply(); } };
$('weather').onclick = e => { const b = e.target.closest('button'); if (b) { state.wx = b.dataset.w; apply(); } };
$('time').oninput = e => { state.sec = +e.target.value * 60; apply(); };

// ---------- sylwester: od 16:00 31 grudnia do 3:00, w Nowy Rok wieczorem tylko po kliknięciu przycisku; z ?sylwester w adresie zawsze ----------
const nyForce = new URLSearchParams(location.search).has('sylwester');
function nyDay() { const d = new Date(), m = d.getMonth(), n = d.getDate(); return m === 11 && n === 31 ? { eve: true, year: d.getFullYear() + 1 } : m === 0 && n === 1 ? { eve: false, year: d.getFullYear() } : nyForce ? { eve: m > 5, far: true, year: d.getFullYear() + (m > 5) } : null; }
const nyNight = () => { const d = nyDay(); return d && !calm.matches && (state.sec > (d.eve || nyForce ? 57600 : state.live ? 86400 : 86380) || state.sec < 10800) && U.uNight.value > .5 && !(state.live && d.eve && !d.far && state.sec < 43200) ? d : null; };
function nyText() {
  const d = nyDay(); $('ny').hidden = !d; if (!d) return; const m = Math.ceil((86400 - state.sec) / 60);
  $('nyT').textContent = d.eve && !d.far && state.live ? `Do Nowego Roku: ${m >= 60 ? `${m / 60 | 0} h ` : ''}${m % 60} min` : `Szczęśliwego Nowego Roku ${d.year}!`;
  $('nyB').hidden = calm.matches || !state.live;
}
$('nyB').onclick = () => { state.live = false; state.season = 3; state.wx = 'sun'; state.sec = 86389; document.body.classList.add('folded'); closeCard(); goal.mpp = Math.max(goal.mpp, 110 / innerHeight); clampGoal(); apply(); };
const fire = (() => { // każda rakieta to 90 iskier po 4 punkty smugi; ruch liczy karta
  const S = 14, N = 90, K = 4, n = S * N * K, dirs = new Float32Array(n * 3), kd = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const q = i / K | 0, j = q % N, y = 1 - 2 * (j + .5) / N, a = j * 2.39996, w = Math.sqrt(1 - y * y), v = .86 + .14 * vhash(q, 7);
    dirs.set([Math.cos(a) * w * v, y * v, Math.sin(a) * w * v], i * 3); kd.set([q / N | 0, i % K, vhash(q, 3)], i * 3);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(dirs, 3)); g.setAttribute('kd', new THREE.BufferAttribute(kd, 3));
  const A = Array.from({ length: S }, () => new THREE.Vector4(0, -999, 0, 99)), B = Array.from({ length: S }, () => new THREE.Vector4(1, 0, 0, 1)), C = Array.from({ length: S }, () => new THREE.Color()), D = Array.from({ length: S }, () => new THREE.Color());
  const m = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uA: { value: A }, uB: { value: B }, uC: { value: C }, uD: { value: D }, uDot: { value: 3 } },
    vertexShader: `attribute vec3 kd; uniform vec4 uA[${S}], uB[${S}]; uniform vec3 uC[${S}], uD[${S}]; uniform float uDot; varying vec3 vC;
      void main(){ int s = int(kd.x + .5); vec4 a = uA[s], b = uB[s]; float up = 1.1, life = b.z, t = a.w - kd.y * .05, r = kd.z; vec3 p = a.xyz; float f, z = 1. - kd.y * .17;
        if (a.w < up) { float k = clamp((t - r * .22) / up, 0., 1.); p.y -= b.w * (1. - k) * (1. - k); p.xz += position.xz * b.x * .012; f = step(.001, k) * (1. - r * .8) * .5; vC = vec3(1.1, .75, .4) * f; }
        else { float e = max(t - up, 0.), k = 1. - exp(-e * (b.y > 1.5 ? 1.7 : 2.8)); vec3 d = position; if (b.y > .5 && b.y < 1.5) d = normalize(vec3(d.x, d.y * .16, d.z));
          p += d * b.x * k; p.y -= b.x * (b.y > 1.5 ? .20 : .09) * e * e; f = smoothstep(life, life * .35, e + r * .5) * z; if (b.y > 1.5) f *= .75 + .5 * step(.5, fract(r * 9. + e * 5.));
          vC = mix(uC[s], uD[s], b.y > 1.5 ? 0. : step(.5, r)) * f * 2.9 + vec3(1.2) * exp(-e * 7.) * f; }
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); gl_PointSize = f > .01 ? max(1.5, uDot * z) : 0.; if (f <= .01) gl_Position = vec4(2., 2., 2., 1.); }`,
    fragmentShader: 'varying vec3 vC; void main(){ float d = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(vC * smoothstep(1., .25, d), 1.); }' }));
  m.frustumCulled = false; m.renderOrder = 60; m.visible = false; scene.add(m);
  const PAL = ['#ff4d5e', '#ffb52e', '#4fd08a', '#4aa8ff', '#c06bff', '#ff7ad0', '#ffe9b0'], glow = post.uniforms.uGlow.value, rnd = (a, b) => a + Math.random() * (b - a); let next = 0, slot = 0, count = -1, dim = 0;
  function launch() {
    const h = view.mpp * innerHeight, w = Math.min(view.mpp * innerWidth, h * 2.2), a = rnd(-.42, .42) * w, b = rnd(-.55, .3) * h, x = view.x + right.x * a - Math.sin(view.az) * b, z = view.z + right.z * a - Math.cos(view.az) * b, H = clamp(h * rnd(.2, .34), 20, 260), k = Math.random(), i = slot++ % S;
    A[i].set(x, ground(clamp(x, -W / 2 + 9, W / 2 - 9), clamp(z, -H0, H0)) + H, z, 0); B[i].set(clamp(h * rnd(.12, .2), 8, 150), k < .55 ? 0 : k < .75 ? 1 : 2, k < .75 ? 2.1 : 3.2, H * .9);
    C[i].set(k < .75 ? PAL[Math.random() * PAL.length | 0] : '#ffc766'); D[i].set(PAL[Math.random() * PAL.length | 0]);
  }
  const H0 = H / 2 - 9;
  return dt => {
    const d = nyNight(), left = 86400 - state.sec, c = d && (d.eve || !state.live) && left <= 10 ? Math.ceil(left) : 0;
    if (c !== count) { if (c) say(`${c}…`); else if (count === 1 && d) { say(`Szczęśliwego Nowego Roku ${d.year}! 🎆`); for (let i = 0; i < 6; i++) launch(); apply(); } count = c; }
    dim += ((d ? .42 : 0) - dim) * Math.min(dt * 2, 1); glow.setRGB(0, 0, 0); let on = 0; // ciemniejsza noc, żeby iskry było widać na śniegu
    for (let i = 0; i < S; i++) { const a = A[i]; if (a.w > 6) continue; a.w += dt; on++; const e = a.w - 1.1; if (e > 0) { const f = Math.min(e * 5, 1) * Math.exp(-e * 2.2) * .22; glow.r += C[i].r * f; glow.g += C[i].g * f; glow.b += C[i].b * f; } }
    for (const k of ['r', 'g', 'b']) glow[k] = Math.min(glow[k], .5) - dim;
    if (d && !c && (next -= dt) < 0) { launch(); next = rnd(.5, 1.5) * (state.sec < 1800 ? .42 : 1.7); }
    m.visible = on > 0; m.material.uniforms.uDot.value = clamp(innerHeight * .009, 5.5, 10) * sharp;
  };
})();

// ---------- karty ----------
const TYPE = { swimming_pool: 'pływalnia', residential: 'budynek mieszkalny', house: 'dom', detached: 'dom wolnostojący', semidetached_house: 'bliźniak', terrace: 'zabudowa szeregowa', apartments: 'budynek wielorodzinny', garage: 'garaż', garages: 'garaże', manufacture: 'budynek gospodarczy lub produkcyjny', service: 'budynek techniczny', outbuilding: 'budynek niemieszkalny', construction: 'w budowie', church: 'kościół', school: 'szkoła', education: 'oświata', retail: 'handel i usługi', supermarket: 'supermarket', commercial: 'usługi', office: 'biuro', warehouse: 'magazyn', industrial: 'budynek przemysłowy', shed: 'szopa', roof: 'wiata' };
// bez &zoom=, bo wtedy na mapie GUNB nie pokazuje się okienko działki
// adresów spraw nie ma w plikach GUNB, więc linkujemy do działki na ich mapie
const gunbLink = (txt, path) => { const a = el('a', txt); a.href = 'https://wyszukiwarka.gunb.gov.pl/' + path; a.target = '_blank'; a.rel = 'noopener'; return a; };
function gunbBox(p) {
  const d = el('div', null, 'gunb');
  d.append(gunbLink('Działka na mapie GUNB', `mapa/?parcel=${encodeURIComponent('321101_2.0001.' + p.n)}`), el('p', 'Kliknij tam zaznaczoną działkę, a potem „Przeszukaj rejestry”. GUNB poprosi o kod z obrazka.', 'm tiny'));
  return d;
}
const ROOF = { flat: 'płaski', shed: 'jednospadowy', gable: 'dwuspadowy', hip: 'czterospadowy' }, STAT = { wydane: 'Decyzja wydana', zgloszenie: 'Zgłoszenie bez sprzeciwu', w_toku: 'W trakcie rozpatrywania' };
const dpl = s => s ? new Date(s + 'T12:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
const card = $('card'); let cardId = 0;
function closeCard() { card.hidden = true; U.uSel.value = -1; cardId++; wake(); }
function openCard(title) { card.textContent = ''; card.hidden = false; card.scrollTop = 0; cardId++; card.append(el('h2', title)); const x = el('button', '×', 'x'); x.setAttribute('aria-label', 'Zamknij'); x.onclick = closeCard; card.append(x); }
const inRing = (g, x, z) => { let c = false; for (let i = 0, j = g.length - 2; i < g.length; j = i, i += 2) if (g[i + 1] > z !== g[j + 1] > z && x < (g[j] - g[i]) * (z - g[i + 1]) / (g[j + 1] - g[i + 1]) + g[i]) c = !c; return c; };
const slug = s => fold(s).replace(/[^a-z0-9]+/g, '-'); let domKeys;
const domKey = i => { if (!domKeys) { const n = {}; for (const b of items) if (b.adr) { const k = slug(b.adr); n[k] = (n[k] || 0) + 1; } domKeys = items.map(b => b.adr && n[slug(b.adr)] === 1 ? slug(b.adr) : 'nr-' + slug(String(b.id))); } return domKeys[i]; }; // adres, a gdy go brak lub się powtarza, numer budynku
function linkBtn(i) {
  const b = el('button', 'Kopiuj link do budynku', 'link'); b.onclick = async () => { const u = `${location.origin}${location.pathname}#dom=${domKey(i)}`; try { await navigator.clipboard.writeText(u); b.textContent = 'Skopiowano'; setTimeout(() => { b.textContent = 'Kopiuj link do budynku'; }, 2500); } catch { prompt('Link do budynku', u); } };
  return b;
}
function openDom(h, move) { // otwiera kartę budynku z adresu strony; na telefonie budynek trafia nad kartę
  const k = new URLSearchParams(h.slice(1)).get('dom'); if (!k) return; domKey(0); const i = domKeys.indexOf(k.toLowerCase()); if (i < 0) return say('Nie ma takiego budynku na mapie.');
  const [x, z] = items[i].c; if (move) { const up = innerWidth <= 700 ? innerHeight * .17 * .1 / Math.sin(view.tilt) : 0; Object.assign(goal, { x: x + Math.sin(goal.az) * up, z: z + Math.cos(goal.az) * up, mpp: .1 }); clampGoal(); Object.assign(view, goal, { tilt: view.tilt }); } select(i, permits.parcels.find(p => inRing(p.g, x, z)));
}
function noPermit(n) {
  card.append(el('h3', 'Działka ' + n), el('p', 'W plikach GUNB (od 2016 roku) nie ma pozwolenia ani zgłoszenia na ten numer działki. Mogło powstać wcześniej albo na numer sprzed podziału.', 'm'), gunbBox({ n }));
}
function parcelCard(p) {
  card.append(el('h3', `Działka ${p.n} · ${nf.format(p.area)} m²`));
  const cs = p.c.map(i => ({ ...permits.cases[i], old: p.o?.[i] }));
  for (const c of cs.slice(0, 8)) {
    const d = el('div', null, 'case'); d.append(el('i', null, c.s), el('div', c.n || c.w));
    d.append(el('div', c.s === 'wydane' ? `${STAT.wydane} ${dpl(c.b)}, wniosek z ${dpl(c.a)}` : `${STAT[c.s]}, złożone ${dpl(c.a)}`, 'm')); if (c.nr) d.append(el('div', 'Nr ' + c.nr, 'm')); if (c.old) d.append(el('div', `Wydano dla działki ${c.old}, później podzielonej`, 'm')); card.append(d);
  }
  if (cs.length > 8) card.append(el('p', `i jeszcze ${cs.length - 8} starszych`, 'm'));
  card.append(gunbBox(p));
  card.append(el('p', p.b ? 'Na działce stoi już budynek wpisany do ewidencji.' : 'W ewidencji nie ma jeszcze budynku na tej działce.', 'm'));
}
// wywóz odpadów: harmonogram ulicy pobierany na bieżąco przy otwarciu karty
const ODPADY = 'https://malinowski.dev/odpady-kalendarz/', BINS = { 'Zmieszane': '#6B747D', 'BIO': '#8a6238', 'Papier': '#239CD9', 'Tworzywo sztuczne': '#F8C931', 'Szkło': '#3CA349' };
const NOBIN = new Set(['garage', 'garages', 'shed', 'roof', 'outbuilding', 'service', 'church', 'school', 'education', 'supermarket', 'retail', 'commercial', 'office', 'warehouse', 'industrial', 'swimming_pool', 'construction']), wasteMem = {};
const wasteGet = u => wasteMem[u] ??= fetch(ODPADY + u, { signal: AbortSignal.timeout(8000) }).then(r => { if (!r.ok) throw r.status; return r.text(); }).catch(e => { delete wasteMem[u]; throw e; });
function calRow(path) { // subskrypcja pliku ulicy, więc nowe terminy dochodzą same
  const u = new URL(path, ODPADY).href, cal = u.replace(/^https/, 'webcal'), d = el('div', null, 'cal'), row = el('div', null, 'seg');
  const g = el('a', 'Google'), a = el('a', 'iPhone / Mac'), c = el('button', 'Kopiuj adres');
  g.href = 'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(cal); g.target = '_blank'; g.rel = 'noopener'; a.href = cal; c.title = 'Do Outlooka i innych kalendarzy';
  c.onclick = async () => { try { await navigator.clipboard.writeText(u); c.textContent = 'Skopiowano'; setTimeout(() => { c.textContent = 'Kopiuj adres'; }, 2500); } catch { prompt('Adres kalendarza', u); } };
  row.append(g, a, c); d.append(el('p', 'Dodaj terminy do kalendarza:'), row); return d;
}
async function wasteCard(adr) {
  const id = cardId, at = adr.lastIndexOf(' '), street = adr.slice(0, at), no = parseInt(adr.slice(at + 1)) || 0, box = el('div', null, 'waste'), src = $('bins').querySelector('.src').cloneNode(true); card.append(el('h3', 'Wywóz odpadów'), box, src); box.append(el('p', 'Wczytuję terminy…', 'm'));
  const say = t => box.replaceChildren(el('p', t, 'm'));
  try {
    const s = JSON.parse(await wasteGet('index.json')).find(s => s.town === 'Bezrzecze' && s.street === street); if (id !== cardId) return;
    const f = s && (s.files.length === 1 ? s.files[0] : s.files.find(f => +f.from && no >= +f.from && (!+f.to || no <= +f.to) && !f.exceptions)); if (!f) return say(s ? 'Termin zależy od numeru domu. Sprawdź go w kalendarzu odpadów.' : 'Tej ulicy nie ma w kalendarzu odpadów.');
    const text = await wasteGet(f.path); if (id !== cardId) return;
    const now = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date()), next = {};
    for (const e of text.replace(/\r?\n /g, '').split('BEGIN:VEVENT').slice(1)) { const d = /DTSTART;VALUE=DATE:(\d{4})(\d\d)(\d\d)/.exec(e)?.slice(1).join('-'), n = /SUMMARY:(.*)/.exec(e)?.[1].trim(); if (d >= now && (!next[n] || d < next[n])) next[n] = d; }
    const list = Object.entries(next).sort((a, b) => a[1].localeCompare(b[1])); if (!list.length) return say('W kalendarzu nie ma jeszcze kolejnych terminów.');
    box.textContent = '';
    for (const [n, d] of list) { const k = Math.round((Date.parse(d) - Date.parse(now)) / 864e5), dot = el('i'); dot.style.background = BINS[n] || '#888'; box.append(dot, el('b', n), el('span', new Date(d + 'T12:00').toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' })), el('span', k === 0 ? 'dzisiaj' : k === 1 ? 'jutro' : `za ${k} dni`, k < 2 ? 'soon' : 'm')); }
    box.after(calRow(f.path));
  } catch { if (id === cardId) say('Nie udało się wczytać terminów wywozu.'); }
}
function select(i, p) {
  const b = items[i]; U.uSel.value = b ? i : -1; wake(); if (!b && !p) return closeCard();
  if (b) {
    const type = TYPE[b.t] || 'budynek'; openCard(b.name || b.adr || type[0].toUpperCase() + type.slice(1)); U.uSel.value = i;
    if (b.name && b.adr) card.append(el('p', b.adr)); if (b.shops?.length) card.append(el('p', 'W budynku: ' + b.shops.join(', '))); if (b.name || b.adr) card.append(el('p', type));
    card.append(el('p', `Wysokość ${nf.format(b.h)} m · obrys ${nf.format(b.area)} m²`), el('p', `Dach ${ROOF[b.roof]}` + (b.lv ? ` · kondygnacje: ${nf.format(b.lv)}` : '')),
      el('p', { 2024: 'Wysokość z pomiaru GUGiK, wrzesień 2024', 2022: 'Wysokość z pomiaru GUGiK, kwiecień 2022' }[b.src] || (b.src === 'osm' && 'Wysokość z OpenStreetMap, wygląd umowny') || 'Nowszy niż pomiar wysokości, bryła szacunkowa', 'm'));
    card.append(linkBtn(i)); if (b.adr && !NOBIN.has(b.t)) wasteCard(b.adr);
  } else openCard('Pozwolenia na budowę');
  if (p) parcelCard(p); else if (b && permits.bld?.length === items.length && permits.bld[i]) noPermit(permits.bld[i]);
}
function stopCard(s) {
  openCard(s.n); U.uSel.value = -1; const id = cardId; card.append(el('p', 'Przystanek ' + s.code + ' · linie ' + s.lines.join(', '), 'm'));
  const box = el('div', null, 'dep'); card.append(box); const note = el('p', '', 'm'); card.append(note);
  const show = (l, t) => { box.textContent = ''; for (const [a, b, c] of l) box.append(el('b', a), el('span', b), el('span', c)); if (!l.length) box.append(el('span', 'Brak kolejnych odjazdów')); note.textContent = t; };
  const list = []; for (const { p, t, o } of tripsFor(state.date)) { const q = pats[p]; q.s.forEach((c, i) => { if (c === s.code && i < q.s.length - 1 && t[i] - o >= state.sec) list.push([t[i] - o, q.line, q.to]); }); }
  show(list.sort((a, b) => a[0] - b[0]).slice(0, 8).map(([t, l, to]) => [l, to, `${String((t / 3600 | 0) % 24).padStart(2, '0')}:${String(t / 60 % 60 | 0).padStart(2, '0')}`]), 'Według rozkładu');
  if (state.live) fetch('https://www.zditm.szczecin.pl/api/v1/displays/' + s.code, { signal: AbortSignal.timeout(8000) }).then(r => r.json()).then(j => { if (id === cardId && j.departures?.length) show(j.departures.slice(0, 8).map(d => [d.line_number, d.direction, d.time_real != null ? `${d.time_real} min` : d.time_scheduled]), 'Na żywo z ZDiTM'); }).catch(() => {});
}
const ray = new THREE.Raycaster(), pv = new THREE.Vector3();
const screen = (x, y, z) => { pv.set(x, y, z).project(cam); return [(pv.x + 1) / 2 * innerWidth, (1 - pv.y) / 2 * innerHeight]; };
function pick(px, py) {
  const S = Math.max(7, sz.value) / view.mpp, near = (x, z) => { const [sx, sy] = screen(x, ground(x, z), z); return Math.abs(px - sx) < S * .5 && py < sy + 4 && py > sy - S * 1.1; };
  const st = stops.find(s => near(s.x, s.z)); if (st) return stopCard(st);
  if (pf.on) { const o = pShown.find(o => near(...o.p.at)); if (o) return select(-1, o.p); }
  ray.setFromCamera(new THREE.Vector2(px / innerWidth * 2 - 1, 1 - py / innerHeight * 2), cam);
  const h = ray.intersectObject(bmesh)[0], i = h ? bid[h.face.a] : -1; let gx, gz;
  if (h) [gx, gz] = items[i].c; else { let y = ground(view.x, view.z); const o = ray.ray.origin, d = ray.ray.direction; for (let k = 0; k < 4; k++) { const t = (y - o.y) / d.y; gx = o.x + d.x * t; gz = o.z + d.z * t; y = ground(gx, gz); } }
  const p = permits.parcels.find(p => inRing(p.g, gx, gz)); select(i, h || pf.on ? p : null);
}

// ---------- szukanie ----------
const fold = s => s.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/\p{M}/gu, ''), nat = new Intl.Collator('pl', { numeric: true });
const index = [...items.map((b, i) => [`${b.name || ''} ${b.adr || ''}`, [b.name, b.adr].filter(Boolean).join(', '), b.c, () => select(i, permits.parcels.find(p => inRing(p.g, ...b.c)))]), ...items.flatMap((b, i) => (b.shops || []).filter(n => n !== b.name).map(n => [n + ' ' + (b.adr || ''), n + (b.adr ? ', ' + b.adr : ''), b.c, () => select(i, permits.parcels.find(p => inRing(p.g, ...b.c)))])), ...stops.map(s => ['przystanek ' + s.n, 'Przystanek ' + s.n, [s.x, s.z], () => stopCard(s)]), ...permits.parcels.map(p => ['dzialka ' + p.n, 'Działka ' + p.n + ' (pozwolenia)', p.at, () => { if (!pf.on) $('tP').click(); select(-1, p); }])].filter(a => a[0].trim()).map(a => [fold(a[0]).split(/\s+/), ...a.slice(1)]);
$('q').oninput = () => {
  const words = fold($('q').value).split(/\s+/).filter(Boolean), ul = $('hits'); ul.textContent = ''; ul.hidden = !words.length; if (!words.length) return;
  const f = index.filter(([s]) => words.every(w => s.some(x => x.startsWith(w)))).sort((a, b) => nat.compare(a[1], b[1])).slice(0, 30);
  for (const [, label, at, go] of f) { const li = el('li'), b = el('button', label); b.onclick = () => { ul.hidden = true; goal.x = at[0]; goal.z = at[1]; goal.mpp = Math.min(goal.mpp, .1); clampGoal(); go(); }; li.append(b); ul.append(li); }
  if (!f.length) ul.append(el('p', 'Nie ma takiego adresu na mapie.'));
};
$('q').onkeydown = e => { if (e.key === 'Enter') $('hits').querySelector('button')?.click(); };
get('stan.json').then(j => { $('gdate').textContent = dpl(j.gunb); }).catch(() => {});
$('info').onclick = () => $('about').showModal();
const press = (id, f) => { $(id).onclick = () => { const v = $(id).getAttribute('aria-pressed') !== 'true'; $(id).setAttribute('aria-pressed', v); f(v); wake(); }; };
let showNames = true;
press('tP', v => { pf.on = v; if (v && waste?.day) wasteOpen(false); $('permit').hidden = !v; if (v) foldOwn(true); buildPermits(); if (v && goal.mpp < .3) { goal.mpp = .5; clampGoal(); } });
$('pX').onclick = () => $('tP').click();
press('tB', v => { routes.visible = v; }); press('tC', v => { showCars = v; }); press('tN', v => { showNames = v; });
$('from').value = pf.from; $('from').oninput = e => { pf.from = +e.target.value; buildPermits(); }; $('infra').onchange = e => { pf.infra = e.target.checked; buildPermits(); };

// ---------- podpisy: nazwa biegnie wzdłuż ulicy i wraca co kilkaset pikseli ----------
const pois = meta.pois.filter(p => !['post_office', 'bus_stop', 'bicycle_rental'].includes(p[1]));
for (const s of items.flatMap(b => b.signs || [])) if (s[11] && !pois.some(p => p[0] === s[0])) pois.push([s[0], s[11], s[3], s[5]]); // lokale znane tylko z poprawek
const streets = net.streets.map(([name, main, parts]) => ({ name, main, parts: parts.map(p => { const o = []; for (let i = 0; i < p.length; i += 2) { if (i) { const n = Math.ceil(Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]) / 15); for (let k = 1; k < n; k++) { const x = p[i - 2] + (p[i] - p[i - 2]) * k / n, z = p[i - 1] + (p[i + 1] - p[i - 1]) * k / n; o.push([x, ground(x, z), z]); } } o.push([p[i], ground(p[i], p[i + 1]), p[i + 1]]); } return o; }) }));
const signed = new Set(items.flatMap(b => (b.signs || []).map(q => q[0]))), POIC = { lottery: '#e8b400', supermarket: '#e8503c', convenience: '#e8503c', restaurant: '#f08a1c', fast_food: '#f08a1c', pastry: '#f08a1c', cafe: '#f08a1c', pharmacy: '#1d9c6b', doctors: '#1d9c6b', dentist: '#1d9c6b', veterinary: '#1d9c6b', place_of_worship: '#8a5bd0', community_centre: '#8a5bd0', school: '#e0a800', kindergarten: '#e0a800' };
const LOGO = { 'Dobra Fala': Object.assign(new Image(), { src: 'logo/dobra-fala.png', onload: wake }) };
function names() {
  ox.clearRect(0, 0, innerWidth, innerHeight); ox.lineJoin = 'round'; ox.textAlign = 'center'; ox.textBaseline = 'middle';
  const used = [], w = innerWidth, h = innerHeight, free = ps => ps.every(([x, y]) => !used.some(u => Math.abs(u[0] - x) < 26 && Math.abs(u[1] - y) < 17));
  const text = (t, x, y, a, size, fill, ink) => { ox.save(); ox.translate(x, y); ox.rotate(a); ox.font = `700 ${size - 3}px ${FONT}`; ox.lineWidth = size > 17 ? 5 : 4.5; ox.strokeStyle = ink; ox.strokeText(t, 0, 0); ox.fillStyle = fill; ox.fillText(t, 0, 0); ox.restore(); };
  for (const b of waste ? [...badges, ...waste.badges] : badges) { const [x, y] = screen(b.x, ground(b.x, b.z) + 5, b.z); if (x < -20 || x > w + 20 || y < -20 || y > h + 20) continue; ox.font = `700 15px ${FONT}`; const lab = b.lab || (b.plan ? b.line + ' plan' : b.line), tw = ox.measureText(lab).width + 12, by = y - 12; for (const [c, e] of [['#fff', 3], [b.color || LINEC[b.line] || '#e0533f', 0]]) { ox.fillStyle = c; ox.beginPath(); ox.roundRect(x - tw / 2 - e, by - 11 - e, tw + 2 * e, 22 + 2 * e, 9 + e); ox.fill(); } ox.fillStyle = b.dark ? '#2b3350' : '#fff'; ox.fillText(lab, x, by + 1); used.push([x, by]); }
  if (!showNames) return;
  if (view.mpp < .32) for (const [t, kind, x, z] of pois) { // miejsca: biała plakietka z kolorem rodzaju
    if (view.mpp < .06 && signed.has(t)) continue; // z bliska wystarczy szyld
    const [sx, sy] = screen(x, ground(x, z) + 9, z); if (sx < -60 || sx > w + 60 || sy < 0 || sy > h) continue;
    const im = LOGO[t]; if (im?.complete && im.naturalWidth) { // zamiast napisu samo logo
      const ih = 52, iw = ih * im.naturalWidth / im.naturalHeight, y0 = sy - ih, ps = []; for (let dx = -iw / 2; dx <= iw / 2; dx += 20) for (let dy = 0; dy <= ih; dy += 13) ps.push([sx + dx, y0 + dy]); if (!free(ps)) continue; used.push(...ps);
      ox.fillStyle = '#1c2c5a38'; ox.beginPath(); ox.roundRect(sx - iw / 2 - 5, y0 - 1.5, iw + 10, ih + 6, 12); ox.fill(); ox.fillStyle = '#fff'; ox.beginPath(); ox.roundRect(sx - iw / 2 - 5, y0 - 3, iw + 10, ih + 6, 12); ox.fill();
      ox.drawImage(im, sx - iw / 2, y0, iw, ih); continue;
    }
    ox.font = `600 14.5px ${FONT}`; const tw = ox.measureText(t).width, bw = tw + 27, ps = []; for (let d = -bw / 2; d <= bw / 2 + 1; d += 20) ps.push([sx + d, sy]); if (!free(ps)) continue; used.push(...ps);
    ox.fillStyle = '#1c2c5a38'; ox.beginPath(); ox.roundRect(sx - bw / 2, sy - 9.5, bw, 22, 11); ox.fill();
    ox.fillStyle = '#ffffffee'; ox.beginPath(); ox.roundRect(sx - bw / 2, sy - 11, bw, 22, 11); ox.fill();
    ox.fillStyle = POIC[kind] || '#3f7be0'; ox.beginPath(); ox.arc(sx - bw / 2 + 11, sy, 5, 0, 7); ox.fill();
    ox.fillStyle = '#2b3350'; ox.fillText(t, sx + 7, sy + 1.5);
  }
  for (const s of streets) {
    if (view.mpp > (s.main ? 2.2 : 1.05)) continue;
    const size = (s.main ? 21.5 : 18.5) + (view.mpp < .12 ? 2 : view.mpp > .9 ? -2 : 0); ox.font = `700 ${size - 3}px ${FONT}`; const tw = ox.measureText(s.name).width; let shown = 0;
    for (const part of s.parts) {
      const P = part.map(p => screen(...p)); let i = 0;
      while (i < P.length) { // kolejne widoczne odcinki
        while (i < P.length && !(P[i][0] > 8 && P[i][0] < w - 8 && P[i][1] > 8 && P[i][1] < h - 8)) i++;
        const c = [0], a = i; while (++i < P.length && P[i][0] > 8 && P[i][0] < w - 8 && P[i][1] > 8 && P[i][1] < h - 8) c.push(c[c.length - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
        const L = c[c.length - 1]; if (c.length < 2 || L < tw * (shown ? 1.05 : .45)) continue;
        const pt = d => { d = clamp(d, 0, L); let k = 1; while (k < c.length - 1 && c[k] < d) k++; const t = (d - c[k - 1]) / Math.max(c[k] - c[k - 1], 1e-6), p = P[a + k - 1], q = P[a + k]; return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; };
        const n = Math.max(1, Math.floor(L / 520));
        for (let r = 0; r < n; r++) for (const sh of [0, -.12, .12, -.24, .24]) {
          const m = L * ((r + .5) / n + sh / n), p = pt(m - tw / 2), q = pt(m + tw / 2), len = Math.hypot(q[0] - p[0], q[1] - p[1]); if (len < 6) continue;
          if (len < Math.min(tw, L) * .9) continue; // zbyt ostry łuk
          let g = Math.atan2(q[1] - p[1], q[0] - p[0]); if (Math.abs(g) > Math.PI / 2) g += Math.PI;
          const cx = (p[0] + q[0]) / 2, cy = (p[1] + q[1]) / 2, ps = []; for (let d = -tw / 2; d <= tw / 2 + 1; d += 20) ps.push([cx + Math.cos(g) * d, cy + Math.sin(g) * d]);
          if (!free(ps)) continue; used.push(...ps); text(s.name, cx, cy, g, size, '#ffffff', '#2b3350'); shown++; break;
        }
      }
    }
  }
}

// ---------- moje położenie: liczone tylko w przeglądarce, nigdzie nie wysyłane ----------
let me = null, meWatch = null, meT = 0;
const ringB = meta.boundary.flat(), inVillage = (x, z, acc) => { const r = Math.min(acc, 60); for (let i = 0; i <= 8; i++) if (inRing(ringB, x + (i ? Math.cos(i * Math.PI / 4) * r : 0), z + (i ? Math.sin(i * Math.PI / 4) * r : 0))) return true; return false; };
function say(t) { const n = $('note'); n.textContent = t; n.hidden = !t; clearTimeout(meT); if (t) meT = setTimeout(() => { n.hidden = true; }, 7000); }
function meStop() { if (meWatch != null) navigator.geolocation.clearWatch(meWatch); meWatch = me = null; $('loc').setAttribute('aria-pressed', false); wake(); }
$('loc').onclick = () => {
  if (meWatch != null) { meStop(); return say(''); }
  if (!navigator.geolocation || !isSecureContext) return say('Lokalizacja działa tylko na stronie otwartej przez https.');
  $('loc').setAttribute('aria-pressed', true); say('Szukam Twojego położenia…');
  meWatch = navigator.geolocation.watchPosition(({ coords: c }) => {
    if (meWatch == null) return;
    const [x, z] = toXZ(c.latitude, c.longitude), first = !me;
    if (!inVillage(x, z, c.accuracy)) { if (first) { meStop(); say('Jesteś poza Bezrzeczem, więc nie pokazuję położenia na mapie.'); } else { meStop(); say('Położenie jest już poza Bezrzeczem.'); } return; }
    me = { x, z, acc: c.accuracy };
    if (first) { if (waste?.follow) setFollow(false); goal.x = x; goal.z = z; goal.mpp = clamp(c.accuracy * 3 / innerWidth, .08, .4); clampGoal(); say(c.accuracy > 100 ? `Położenie przybliżone, z dokładnością do ${nf.format(Math.round(c.accuracy))} m.` : ''); } wake();
  }, e => {
    if (e.code !== 1 && me) return; // chwilowy brak sygnału: zostaje ostatnie położenie
    meStop(); say(e.code === 1 ? 'Brak zgody na lokalizację. Możesz ją włączyć w ustawieniach przeglądarki dla tej strony.' : 'Nie udało się ustalić położenia. Spróbuj ponownie za chwilę.');
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 });
};
function drawMe() {
  if (!me) return; const y = ground(me.x, me.z) + .5, [sx, sy] = screen(me.x, y, me.z);
  if (me.acc < 400) { ox.beginPath(); for (let i = 0; i <= 40; i++) { const a = i * Math.PI / 20, p = screen(me.x + Math.cos(a) * me.acc, y, me.z + Math.sin(a) * me.acc); ox[i ? 'lineTo' : 'moveTo'](...p); } ox.fillStyle = '#2f7bff2e'; ox.fill(); ox.strokeStyle = '#2f7bffaa'; ox.lineWidth = 2; ox.stroke(); }
  for (const [r, c] of [[13, '#1c2c5a40'], [11, '#fff'], [7.5, '#2f7bff']]) { ox.fillStyle = c; ox.beginPath(); ox.arc(sx, sy + (r === 13 ? 2 : 0), r, 0, 7); ox.fill(); }
}

// ---------- pętla ----------
let badgeKey = '', slow = 16, prev = performance.now(), last = performance.now(), hashT = 0, shown = 0, minute = -1;
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min((t - last) / 1000, .1); if (dt < .012 && !dirty) return; last = t;
  slow = slow * .97 + (t - prev) * .03; prev = t; if (slow > 21 && sharp > 1 && t > 6000 && document.hasFocus()) { quality = Math.max(1, sharp - .25); slow = 16; resize(); } // wolniejsza karta: mniej pikseli
  let d = 0;
  for (const k of ['x', 'z', 'mpp', 'az']) { const e = goal[k] - view[k], lim = k === 'mpp' ? view.mpp * .002 : k === 'az' ? .001 : view.mpp * .3; if (Math.abs(e) > lim && !calm.matches) { view[k] += e * (1 - Math.exp(-dt * 13)); d = 1; } else view[k] = goal[k]; }
  if (state.live) { clockLive(); const m = state.sec / 60 | 0; if (m !== minute) { minute = m; apply(); } } else state.sec = (state.sec + dt) % 86400;
  U.uT.value = calm.matches ? 0 : (t / 1000) % 3600; nBeam = 0;
  stepCars(calm.matches ? 0 : dt); drawBuses(dt); drawWaste(calm.matches ? 1 : dt); beams.count = nBeam; beams.instanceMatrix.needsUpdate = true;
  border.visible = view.mpp > .3; panels.visible = view.mpp < .45; terrainLod(view.mpp > 1.2);
  if (routes.visible) buildRoutes(Math.max(1, Math.pow(1.4, Math.round(Math.log(view.mpp * 3.2) / Math.log(1.4)))));
  place(); fire(dt); renderer.setRenderTarget(rt); renderer.render(scene, cam); finish();
  const bk = (waste ? [...badges, ...waste.badges] : badges).map(b => { const [x, y] = screen(b.x, ground(b.x, b.z) + 5, b.z); return x < -20 || x > innerWidth + 20 || y < -20 || y > innerHeight + 20 ? '' : `${Math.round(x * 2)},${Math.round(y * 2)},${b.lab || b.line}${b.plan}`; }).join();
  if (d || dirty > 0 || bk !== badgeKey) { badgeKey = bk; names(); drawMe(); } // napisy rysujemy tylko, gdy coś się przesunęło
 
  if (d || dirty > 0) { dirty--; clearTimeout(hashT); hashT = setTimeout(() => history.replaceState(null, '', `#x=${view.x.toFixed(0)}&z=${view.z.toFixed(0)}&m=${view.mpp.toFixed(3)}&a=${view.az.toFixed(2)}${U.uSel.value >= 0 ? '&dom=' + domKey(U.uSel.value) : ''}`), 400); }
}
$('sub').textContent = `gmina Dobra · ${nf.format(items.length)} budynków`;
clockLive(); buildPermits(); apply();
await Promise.all([pollWeather(), pollBus()]);
setInterval(pollWeather, 6e5); setInterval(pollBus, 1e4);
openDom(location.hash, !start.has('x')); addEventListener('hashchange', () => openDom(location.hash, true));
requestAnimationFrame(frame); $('load').hidden = true;
