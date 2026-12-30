import * as THREE from './vendor/three.module.min.js';
import { makeTiles, makeTrees, LAYERS, TS, CELL, KINDS } from './art.js';

const $ = id => document.getElementById(id);
const canvas = $('c');
const get = async (u, t = 'json') => { const r = await fetch('data/' + u); if (!r.ok) throw new Error(u + ': ' + r.status); return r[t](); };
const pic = u => get(u, 'blob').then(b => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none', imageOrientation: 'none' }));
const [meta, bjson, bbin, tbin, trbin, cover, sdf, net, permits] = await Promise.all([
  get('meta.json'), get('buildings.json'), get('buildings.bin', 'arrayBuffer'), get('terrain.bin', 'arrayBuffer'), get('trees.bin', 'arrayBuffer'),
  pic('cover.png'), pic('sdf.png'), get('network.json'), get('permits.json'),
]).catch(e => { $('load').textContent = 'Nie udało się wczytać mapy. Odśwież stronę.'; throw e; });

const [W, H] = meta.extent, LAT = 53.458, LON = 14.455;
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const vhash = (x, y) => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const nf = new Intl.NumberFormat('pl-PL');
const el = (tag, txt, cl) => { const e = document.createElement(tag); if (txt != null) e.textContent = txt; if (cl) e.className = cl; return e; };

// ---------- scena ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
const scene = new THREE.Scene();
const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 10, 6000);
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
tiles.colorSpace = THREE.SRGBColorSpace; tiles.wrapS = tiles.wrapT = THREE.RepeatWrapping; tiles.magFilter = THREE.NearestFilter; tiles.minFilter = THREE.LinearMipmapLinearFilter; tiles.generateMipmaps = true;
const inside = (() => { // maska obrębu, miękko przygaszona poza granicą
  const c = document.createElement('canvas'); c.width = W / 4; c.height = H / 4; const x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#fff'; x.beginPath();
  meta.boundary.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo']((a + W / 2) / 4, (b + H / 2) / 4)); x.fill();
  const t = new THREE.CanvasTexture(c); t.flipY = false; return t;
})();
{
  const g = new THREE.PlaneGeometry(W, H, T.cols - 1, T.rows - 1).rotateX(-Math.PI / 2), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, T.base + hgt[i] / 100);
  g.computeVertexNormals();
  const m = new THREE.MeshLambertMaterial(), L = n => LAYERS.indexOf(n) + '.';
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, U, { tCover: { value: rawTex(cover, THREE.NearestFilter) }, tSdf: { value: rawTex(sdf, THREE.LinearFilter) }, tTiles: { value: tiles }, tIn: { value: inside } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      precision highp sampler2DArray;
      uniform sampler2D tCover, tSdf, tIn; uniform sampler2DArray tTiles; uniform float uSnow, uWet, uCloud, uT, uPx, uNight; varying vec3 vW;
      float hh(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.13 + p.y); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hh(i), hh(i + vec2(1, 0)), f.x), mix(hh(i + vec2(0, 1)), hh(i + vec2(1, 1)), f.x), f.y); }
      vec3 tl(float l){ return texture(tTiles, vec3(vW.xz / 8., l)).rgb; }`)
      .replace('#include <map_fragment>', `
      vec2 w = vW.xz, uv0 = w / vec2(${W}., ${H}.) + .5, sz = vec2(textureSize(tCover, 0));
      vec2 wob = (vec2(vn(w * .45), vn(w * .45 + 57.)) - .5) * 2.4;                     // miękkie granice łąk i lasów
      vec3 k0 = texture(tCover, uv0).rgb, k = texture(tCover, uv0 + wob / vec2(${W}., ${H}.)).rgb;
      float cls = floor(k.r * 255. + .5), alt = hh(floor(w / 8.));
      if (alt > .74) cls = cls == ${L('grass')} ? ${L('grassF')} : cls == ${L('meadow')} ? ${L('meadowF')} : cls == ${L('residential')} ? ${L('lawnF')} : cls;
      vec3 c = tl(cls);
      vec3 snowC = vec3(.82, .89, .97), lum = vec3(dot(c, vec3(.3, .6, .1)));
      c = mix(c, snowC * (.82 + .35 * lum), uSnow * (cls == ${L('forest')} ? .72 : .9));
      vec3 S = (texture(tSdf, uv0).rgb * 255. - 128.) / 16.;
      float ln = max(.22, uPx * .8), nz = (vn(w * 1.3) - .5) * .5;
      vec3 edge = c * vec3(.62, .70, .66);
      float dp = S.g + nz * .7;                                                          // ścieżki i drogi gruntowe
      if (dp > -ln) { vec3 q = k0.b > .5 ? tl(${L('path')}) : tl(${L('dirt')}); q = mix(q, snowC * .93, uSnow * .55); c = dp < 0. ? edge : dp < ln * 1.2 ? q * .84 : q; }
      float dr = S.r;                                                                    // jezdnie z krawężnikiem
      if (dr > -ln) {
        vec3 q = k0.g > .5 ? tl(${L('paving')}) : tl(${L('asphalt')});
        q = mix(q, snowC * .8, uSnow * .35); q *= 1. - .3 * uWet;
        c = dr < 0. ? edge * .92 : dr < max(.38, uPx) ? mix(vec3(.80, .79, .74), snowC, uSnow * .6) : dr < max(.38, uPx) + ln ? q * .80 : q;
      }
      float dw = S.b;                                                                    // woda z pianą przy brzegu
      if (dw > -.45) {
        vec2 fl = vec2(floor(uT * 2.) * .125, 0.);
        vec3 q = texture(tTiles, vec3((w + fl) / 8., ${L('water')})).rgb;
        float foam = step(dw, .55 + .25 * sin(uT * 1.4 + vn(w * .5) * 9.));
        q = mix(q, vec3(.78, .92, 1.), foam); q = mix(q, vec3(.62, .78, .9), uSnow * .35);
        c = dw < 0. ? vec3(.33, .27, .2) : q;
      }
      c *= 1. - uCloud * .16 * smoothstep(.45, .62, vn(w / 170. + vec2(uT * .02, uT * .008)));
      float ins = texture(tIn, uv0).r;
      c = mix(mix(vec3(dot(c, vec3(.3, .6, .1))), c, .55) * vec3(.72, .78, .84), c, smoothstep(.3, .7, ins));
      diffuseColor.rgb = c;`);
  };
  const mesh = new THREE.Mesh(g, m); mesh.receiveShadow = true; mesh.renderOrder = -10; scene.add(mesh);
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
{ const a = []; ribbon(a, [...meta.boundary.flat()], 1.8, .3, 7, 5); lay(a, '#fff6d8', -8, .9); }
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
    float h1(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }`)
    .replace('#include <color_fragment>', `
    vec3 col = vTint, glow = vec3(0.); float u = vWall.x, v = vWall.y, fine = 1. - smoothstep(.22, .5, uPx);
    vec3 snowC = vec3(.86, .92, .99);
    if (vKind < .5) {                                                       // dachówki
      float row = v / .62, f = fract(row), j = fract(u / 1.1 + .5 * mod(floor(row), 2.));
      float t = f < .26 ? .78 : f > .8 ? 1.12 : 1.; if (j < .14 && f >= .26) t *= .88;
      col *= mix(1., t, fine); col *= 1. - .12 * uWet;
      col = mix(col, snowC * mix(1., .93 + .07 * t, fine), uSnow * .88 * smoothstep(.45, .7, vUp));
    } else if (vKind > 6.5) {                                               // dach płaski
      float g = step(.08, fract(u / 4.)) * step(.08, fract(v / 4.)); col *= mix(1., .9 + .1 * g, fine);
      col = mix(col, snowC, uSnow * .88);
    } else if (vKind > 3.5 && vKind < 4.5) { col = mix(col, snowC, uSnow * .5);
    } else if (vKind < 5.5) {
      float top = vWall.z, L = vWall.w, big = step(abs(vKind - 2.), .5) + step(4.5, vKind);
      if (v < .4) col *= vec3(.66, .64, .70);
      if (top - v < .55) col *= vec3(.80, .80, .90);                        // cień pod okapem
      if (big < .5 && L > 2.2) {
        float n = max(1., floor((L - .5) / 2.7)), cell = L / n, cu = floor(u / cell + n * .5) + .5 - n * .5, uc = cu * cell;
        float fl = floor(v / 2.8), vb = fl * 2.8 + .95, t = top + vSlope * (uc - u), r = h1(vec3(cu * 7. + L, fl * 13., vId)), du = abs(u - uc);
        bool door = vKind > 2.5 && fl < .5 && abs(cu - (mod(n, 2.) < .5 ? .5 : 0.)) < .1;
        if (door) {
          float dv = v - .1; vec3 dc = .5 + .5 * cos(6.28 * (h1(vec3(vId, 3., 1.)) + vec3(0., .33, .67))); dc = mix(vec3(.55, .28, .16), dc * vec3(.75, .5, .6), step(.45, h1(vec3(vId, 9., 2.))));
          if (du < .78 && v < 2.5) col = vec3(.93, .92, .88);
          if (du < .58 && v < 2.28) { col = dc; if (v > 1.45 && v < 2.0 && du < .34) { col = vec3(.55, .82, .97); glow = vec3(1., .72, .34) * uNight; } if (abs(u - uc - .4) < .09 && abs(v - 1.15) < .1) col = vec3(1., .85, .3); }
          if (v < .25 && du < .95) col = vec3(.62, .62, .66);
        } else if (fl >= 0. && min(t, t - abs(vSlope) * .7) > vb + 1.75 && r > .1) {
          float a = v - vb;
          if (du < .82 && a > -.16 && a < 1.42) { col = vec3(.97, .97, .98); if (a < -.02) col = vec3(.70, .70, .76); }
          if (du < .64 && a > 0. && a < 1.26) {
            col = mix(vec3(.13, .38, .72), vec3(.36, .70, .95), step(.62, a)); if (fract((u - uc + a) * .9 + .2) < .22) col = vec3(.82, .95, 1.);
            if (du < .055 || abs(a - .62) < .055) col = vec3(.97);
            float on = step(h1(vec3(vId, cu + L, fl + 3.)), .5); glow = mix(vec3(1., .60, .20), vec3(1., .80, .46), r) * on * uNight; if (on * uNight > .3) col *= .4;
          }
          if (r > .8 && fl > .5 && a > -.42 && a < .02 && du < .74) col = a < -.22 ? vec3(.55, .27, .16) : fract(u * 3.) < .5 ? vec3(.93, .25, .32) : vec3(.27, .62, .27);
        }
      } else if (vKind > 4.5 && L > 2.) {                                   // brama garażowa
        float du = abs(u); if (du < min(1.35, L * .42) && v < 2.15 && v < top - .2) col = fract(v / .5) < .16 ? vec3(.58, .62, .68) : vec3(.80, .83, .87);
      }
    }
    if (abs(vId - uSel) < .5) { col = mix(col, vec3(1., .82, .2), .55); glow += vec3(.25, .16, .0); }
    diffuseColor.rgb = col;`)
    .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += glow * 1.1;');
};
const bmesh = new THREE.Mesh(bg, bmat);
bmesh.scale.setScalar(1 / 16); bmesh.castShadow = bmesh.receiveShadow = true; bmesh.frustumCulled = false; scene.add(bmesh);
bg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

// ---------- sprite'y: drzewa, znaki ----------
const quad = new THREE.PlaneGeometry(1, 1).translate(0, .5, 0);
const inst = (n, sets) => { const g = new THREE.InstancedBufferGeometry(); g.index = quad.index; g.setAttribute('position', quad.attributes.position); g.setAttribute('uv', quad.attributes.uv); for (const [k, a, s] of sets) g.setAttribute(k, new THREE.InstancedBufferAttribute(a, s)); g.instanceCount = n; return g; };
const spriteMat = (tex, cols, extra = '') => new THREE.ShaderMaterial({
  uniforms: { ...U, tA: { value: tex }, uCols: { value: cols } },
  vertexShader: `attribute vec4 at; attribute vec3 kd; uniform vec3 uRight; uniform float uT, uCols, uWind; varying vec2 vUv; varying float vL;
    void main(){ vec3 p = at.xyz + uRight * position.x * kd.y + vec3(0., position.y * at.w, 0.);
      ${extra || 'p += uRight * floor(sin(uT * 1.7 + at.x * .13 + at.z * .09) * 1.99) * .09 * uWind * step(.4, position.y) * min(at.w * .12, 1.);'}
      vUv = vec2((kd.x + (kd.z > .5 ? 1. - uv.x : uv.x)) / uCols, uv.y); vL = .93 + .14 * fract(at.x * .37 + at.z * .21); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
  fragmentShader: `uniform sampler2D tA; uniform vec3 uLight; varying vec2 vUv; varying float vL;
    void main(){ vec4 c = texture2D(tA, vUv); if (c.a < .5) discard; gl_FragColor = vec4(c.rgb * vL * ${extra ? 'max(uLight, vec3(.6))' : 'uLight'}, .5); }`,
});
const treeCanvas = document.createElement('canvas'); treeCanvas.width = CELL * KINDS; treeCanvas.height = CELL;
const treeTex = new THREE.CanvasTexture(treeCanvas); treeTex.colorSpace = THREE.SRGBColorSpace; treeTex.magFilter = THREE.NearestFilter; treeTex.minFilter = THREE.NearestMipmapLinearFilter;
(() => {
  const td = new Int16Array(trbin), n = td.length / 4, at = new Float32Array(n * 4), kd = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = td[i * 4] / 10, z = td[i * 4 + 1] / 10, hh = td[i * 4 + 3], h = Math.abs(hh) / 10, r = vhash(td[i * 4], td[i * 4 + 1]);
    const k = hh < 0 ? (r < .5 ? 4 : 5) : h < 4 ? 6 : r > .965 ? 7 : h > 15 && r < .5 ? 3 : (r * 9 | 0) % 3;
    const hs = k === 6 ? Math.max(h * 2.2, 5) : h * 1.3, w = k === 6 ? hs * .8 : Math.min(hs * .82, 13);
    at.set([x, ground(x, z) - hs * .03, z, hs], i * 4); kd.set([k, w, r > .5 ? 1 : 0], i * 3);
  }
  const m = new THREE.Mesh(inst(n, [['at', at, 4], ['kd', kd, 3]]), spriteMat(treeTex, KINDS)); m.frustumCulled = false; scene.add(m);
  const g = inst(n, [['at', at, 4], ['kd', kd, 3]]);
  const mat = new THREE.ShaderMaterial({ depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -30, side: THREE.DoubleSide,
    vertexShader: 'attribute vec4 at; attribute vec3 kd; varying vec2 vQ; void main(){ vQ = vec2(position.x, position.y - .5) * 2.; float r = kd.y * (kd.x == 6. ? .36 : .34); vec3 p = at.xyz + vec3(vQ.x * r + r * .22, at.w * .03 + .25, vQ.y * r * .8 + r * .1); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }',
    fragmentShader: 'varying vec2 vQ; void main(){ if (dot(vQ, vQ) > 1.) discard; gl_FragColor = vec4(.55, .66, .74, 1.); }' });
  const s = new THREE.Mesh(g, mat); s.frustumCulled = false; s.renderOrder = -5; scene.add(s);
})();

// ---------- ogrodzenia i słupy ----------
{
  const dummy = new THREE.Object3D(), tint = new THREE.Color(), bars = { fence: ['#c9a274', 1.2], wall: ['#d6cdbf', 1.6], retaining_wall: ['#bdb3a6', 1], hedge: ['#4fa850', 1.5] }, seg = [];
  for (const [k, pts] of meta.fences) for (let i = 1; i < pts.length; i++) {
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

// ---------- pojazdy ----------
const boxes = list => { const pos = [], nor = [], part = []; for (const [x, y, z, w, h, d, p] of list) { const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z).toNonIndexed(); pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); for (let i = 0; i < 36; i++) part.push(p); } const g = geo(pos); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('part', new THREE.Float32BufferAttribute(part, 1)); return g; };
// część: 0 nadwozie, 1 szyby, 2 koła, 3 światła przednie, 4 tylne, 5 jasny dach
const CAR = boxes([[0, .75, 0, 4.3, .75, 1.95, 0], [-.2, 1.4, 0, 2.3, .65, 1.75, 1], [-.2, 1.78, 0, 2.0, .16, 1.6, 0], [1.3, .36, 0, .8, .7, 2.05, 2], [-1.3, .36, 0, .8, .7, 2.05, 2], [2.13, .85, .62, .12, .3, .42, 3], [2.13, .85, -.62, .12, .3, .42, 3], [-2.13, .85, .62, .12, .3, .42, 4], [-2.13, .85, -.62, .12, .3, .42, 4]]);
const BUS = boxes([[0, 1.1, 0, 12, 1.5, 2.7, 0], [0, 2.3, 0, 11.9, 1.0, 2.6, 1], [0, 2.98, 0, 12, .42, 2.7, 5], [3.7, .45, 0, 1.1, .9, 2.8, 2], [-3.2, .45, 0, 1.1, .9, 2.8, 2], [6, 1, .9, .12, .35, .5, 3], [6, 1, -.9, .12, .35, .5, 3], [-6, 1, .9, .12, .35, .5, 4], [-6, 1, -.9, .12, .35, .5, 4], [-4.6, 2.3, 0, .35, 1.04, 2.64, 0], [-1.6, 2.3, 0, .3, 1.04, 2.64, 0], [1.8, 2.3, 0, .3, 1.04, 2.64, 0]]);
const vmat = new THREE.MeshLambertMaterial();
vmat.onBeforeCompile = s => {
  Object.assign(s.uniforms, U);
  s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float part; flat varying float vPart;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvPart = part;');
  s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight; flat varying float vPart;')
    .replace('#include <color_fragment>', `#include <color_fragment>
      vec3 gl = vec3(0.); float p = floor(vPart + .5);
      if (p == 1.) diffuseColor.rgb = vec3(.20, .42, .66); else if (p == 2.) diffuseColor.rgb = vec3(.05, .05, .08);
      else if (p == 3.) { diffuseColor.rgb = vec3(1., .95, .7); gl = vec3(1., .9, .6) * uNight; } else if (p == 4.) { diffuseColor.rgb = vec3(.8, .06, .05); gl = vec3(.9, .05, .03) * uNight; } else if (p == 5.) diffuseColor.rgb = vec3(.95, .95, .93);`)
    .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += gl;');
};
const MAXC = 220, MAXB = 24, M4 = new THREE.Matrix4(), Q4 = new THREE.Quaternion(), V1 = new THREE.Vector3(), V2 = new THREE.Vector3(1, 1, 1), EU = new THREE.Euler(0, 0, 0, 'YZX');
const fleet = (g, n) => { const m = new THREE.InstancedMesh(g, vmat, n); m.setColorAt(0, new THREE.Color(1, 1, 1)); m.count = 0; m.frustumCulled = false; scene.add(m); return m; };
const carM = fleet(CAR, MAXC), busM = fleet(BUS, MAXB);
const beamG = (() => { const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(.5, 0, 0); return g; })();
const beams = new THREE.InstancedMesh(beamG, new THREE.ShaderMaterial({ uniforms: U, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -50,
  vertexShader: 'varying vec2 vU; void main(){ vU = vec2(position.x, position.z * 2.); gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.); }',
  fragmentShader: 'uniform float uNight; varying vec2 vU; void main(){ float a = step(abs(vU.y), .25 + .75 * vU.x) * (1. - vU.x); a = floor(a * 5.) / 5.; gl_FragColor = vec4(1., .85, .5, a * .42 * uNight); }' }), MAXC + MAXB);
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
async function pollBus() {
  if (!state.live) { liveBus = null; return; }
  try {
    const r = await fetch('https://www.zditm.szczecin.pl/api/v1/vehicles', { signal: AbortSignal.timeout(9000) }); if (!r.ok) throw 0;
    const old = new Map((liveBus || []).map(b => [b.id, b]));
    const all = (await r.json()).data.filter(v => LINEC[v.line_number]); gpsLines = new Set(all.map(v => v.line_number));
    liveBus = all.map(v => { const [x, z] = toXZ(v.latitude, v.longitude), o = old.get(v.vehicle_id); return { id: v.vehicle_id, line: v.line_number, to: v.direction, late: v.punctuality, tx: x, tz: z, x: o ? o.x : x, z: o ? o.z : z, a: (v.bearing - 90) * Math.PI / 180 }; }).filter(b => onMap(b.tx, b.tz));
  } catch { liveBus = null; }
}
function drawBuses(dt) {
  let list;
  if (state.live && liveBus) { for (const b of liveBus) { const f = 1 - Math.exp(-dt * .35); b.x += (b.tx - b.x) * f; b.z += (b.tz - b.z) * f; } 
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

// ---------- znaki: przystanki i place budowy ----------
const signC = document.createElement('canvas'); signC.width = 128; signC.height = 32;
{ const x = signC.getContext('2d'), R = (c, ...r) => { x.fillStyle = c; x.fillRect(...r); };
  const ink = '#1e2c3e';
  R(ink, 14, 12, 4, 20); R('#c8d0dc', 15, 13, 2, 18); R(ink, 6, 1, 20, 14); R('#2f6fd6', 7, 2, 18, 12); R('#fff', 10, 4, 12, 7); R('#2f6fd6', 11, 5, 10, 3); R(ink, 11, 11, 3, 2); R(ink, 18, 11, 3, 2);
  [['#2f8cff', '#a9d2ff'], ['#b26bff', '#e2c8ff'], ['#ff9d1c', '#ffdda3']].forEach(([c, l], i) => { const o = 32 + i * 32;
    R(ink, o + 14, 18, 4, 14); R('#b98a5c', o + 15, 19, 2, 12); R(ink, o + 3, 2, 26, 18); R(c, o + 4, 3, 24, 16); R(l, o + 4, 3, 24, 2);
    R('#fff', o + 9, 11, 14, 5); for (let k = 0; k < 5; k++) R('#fff', o + 15 - k * 2, 6 + k, 2 + k * 4, 1); R(c, o + 14, 13, 4, 3); }); }
const signT = new THREE.CanvasTexture(signC); signT.colorSpace = THREE.SRGBColorSpace; signT.magFilter = signT.minFilter = THREE.NearestFilter; signT.generateMipmaps = false;
const stops = Object.values(bus.stops).map(([n, x, z, code, lines]) => ({ n, x, z, code, lines }));
const signs = arr => { const at = new Float32Array(arr.length * 4), kd = new Float32Array(arr.length * 3); arr.forEach((s, i) => { at.set([s.x, ground(s.x, s.z), s.z, 1], i * 4); kd.set([s.k, 1, 0], i * 3); });
  const m = new THREE.Mesh(inst(arr.length, [['at', at, 4], ['kd', kd, 3]]), spriteMat(signT, 4, 'float S = max(7., uSz); p = at.xyz + uRight * position.x * S + vec3(0., position.y * S * 1.3, 0.);')); m.material.uniforms.uSz = sz; m.material.vertexShader = 'uniform float uSz;\n' + m.material.vertexShader; m.frustumCulled = false; m.renderOrder = 5; scene.add(m); return m; };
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

// ---------- kontury i opady ----------
const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType) });
const post = new THREE.ShaderMaterial({
  uniforms: { ...U, tC: { value: rt.texture }, tD: { value: rt.depthTexture }, uM: { value: 1 }, uK: { value: 1 }, uRain: { value: 0 }, uFlake: { value: 0 }, uFog: { value: 0 }, uPan: { value: new THREE.Vector2() } }, depthTest: false, depthWrite: false,
  vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0., 1.); }',
  fragmentShader: `uniform sampler2D tC, tD; uniform float uM, uK, uRain, uFlake, uFog, uT, uNight; uniform vec2 uPan;
    float D(ivec2 p){ return texelFetch(tD, clamp(p, ivec2(0), textureSize(tD, 0) - 1), 0).r * 5990.; }
    float h2(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.13 + p.y); }
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); float d = D(p); vec4 t = texelFetch(tC, p, 0); vec3 c = t.rgb;
      if (t.a > .75) {
        float l = D(p + ivec2(-1,0)), r = D(p + ivec2(1,0)), u = D(p + ivec2(0,1)), b = D(p + ivec2(0,-1));
        float far = max(max(l + r - 2. * d, u + b - 2. * d), 0.), T = 1.5 + uM * 2.4, edge = smoothstep(T, T * 1.5, far), ridge = smoothstep(uM * .45, uM, far) * (1. - edge);
        c = mix(c, c * vec3(.16, .17, .30), edge * uK); c *= 1. + ridge * .28 * uK;
      }
      vec2 f = gl_FragCoord.xy;
      if (uFog > 0.) c = mix(c, mix(vec3(.62, .70, .78), vec3(.06, .08, .16), uNight), uFog);
      if (uRain > 0.) for (int i = 0; i < 2; i++) { float z = float(i), sp = 230. + z * 90.; vec2 q = f + uPan * (.6 + z * .3) + vec2(-f.y * .22, 0.); q.y += uT * sp; vec2 g = vec2(9. + z * 5., 46. + z * 20.); q.y += h2(vec2(floor(q.x / g.x), z)) * 300.; vec2 id = floor(q / g), m = mod(q, g); if (h2(id + z * 17.) < uRain && m.x < 1. && m.y < 7. + z * 4.) c = mix(c, vec3(.72, .85, 1.), .38 + z * .12); }
      if (uFlake > 0.) for (int i = 0; i < 3; i++) { float z = float(i); vec2 q = f + uPan * (.5 + z * .25); q.y += uT * (26. + z * 14.); q.x += sin(uT * .9 + z * 2. + q.y * .02) * 9.; vec2 g = vec2(30. - z * 5.), id = floor(q / g), m = mod(q, g), o = floor(vec2(h2(id), h2(id + 9.)) * (g - 3.)); if (h2(id + z * 31.) < uFlake && all(greaterThanEqual(m, o)) && all(lessThan(m, o + 1. + step(1.5, z)))) c = mix(c, vec3(1.), .92); }
      gl_FragColor = vec4(c, 1.);
      #include <colorspace_fragment>
      gl_FragColor.rgb = floor(gl_FragColor.rgb * 40. + .5) / 40.;
    }` });
const postScene = new THREE.Scene(), postCam = new THREE.Camera();
{ const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), post); q.frustumCulled = false; postScene.add(q); }

// ---------- widok ----------
const start = new URLSearchParams(location.hash.slice(1)), num = (k, d) => start.has(k) && isFinite(+start.get(k)) ? +start.get(k) : d;
const view = { x: num('x', 330), z: num('z', 130), mpp: num('m', .17), az: num('a', .62), tilt: .82 }, goal = { ...view };
const HOME = () => ({ x: -10, z: 40, mpp: Math.max(2700 / innerWidth, 2300 / innerHeight), az: .62 });
const MINM = .04, MAXM = 4; let dirty = 3, PIX = 1.5, vw = 1, vh = 1, lastShadow = '';
function wake() { dirty = Math.max(dirty, 2); }
const over = $('over'), ox = over.getContext('2d');
function resize() {
  const dpr = devicePixelRatio || 1; PIX = Math.max(2, Math.round(1.5 * dpr)) / dpr;
  vw = Math.ceil(innerWidth / PIX); vh = Math.ceil(innerHeight / PIX);
  renderer.setPixelRatio(1); renderer.setSize(vw, vh, false); rt.setSize(vw, vh);
  over.width = innerWidth * dpr; over.height = innerHeight * dpr; ox.setTransform(dpr, 0, 0, dpr, 0, 0); wake();
}
addEventListener('resize', resize); resize();
const right = new THREE.Vector3(), upv = new THREE.Vector3(), dir = new THREE.Vector3(), tgt = new THREE.Vector3(), sunDir = new THREE.Vector3(0, 1, 0);
function place() {
  const { x, z, mpp, az, tilt } = view, m = mpp * PIX;
  dir.set(Math.sin(az) * Math.cos(tilt), Math.sin(tilt), Math.cos(az) * Math.cos(tilt)); right.set(Math.cos(az), 0, -Math.sin(az)); upv.crossVectors(dir, right);
  tgt.set(x, ground(x, z), z); const a = Math.round(tgt.dot(right) / m), b = Math.round(tgt.dot(upv) / m); // skok o całe piksele, bez drżenia
  tgt.addScaledVector(right, a * m - tgt.dot(right)).addScaledVector(upv, b * m - tgt.dot(upv));
  cam.left = -vw / 2 * m; cam.right = vw / 2 * m; cam.top = vh / 2 * m; cam.bottom = -vh / 2 * m;
  cam.position.copy(tgt).addScaledVector(dir, 3000); cam.up.set(0, 1, 0); cam.lookAt(tgt); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  U.uRight.value.copy(right); U.uPx.value = m; sz.value = Math.min(m * 26, 60); post.uniforms.uM.value = m; post.uniforms.uK.value = clamp((1.7 - m) / 1.1, 0, 1); post.uniforms.uPan.value.set(a, b);
  const r = Math.min(Math.hypot(vw, vh / Math.sin(tilt)) / 2 * m * 1.12 + 40, 2400), R = Math.pow(1.25, Math.ceil(Math.log(r) / Math.log(1.25))), g = R / 24, sx = Math.round(x / g) * g, sy = Math.round(z / g) * g;
  const key = [R.toFixed(1), sx.toFixed(1), sy.toFixed(1), sunDir.x.toFixed(3), sunDir.y.toFixed(3)].join();
  if (key !== lastShadow) { lastShadow = key; const sc = sun.shadow.camera; sun.target.position.set(sx, 45, sy); sun.position.copy(sun.target.position).addScaledVector(sunDir, 2600); sc.left = sc.bottom = -R * 1.05; sc.right = sc.top = R * 1.05; sc.near = 50; sc.far = 5200; sc.updateProjectionMatrix(); sun.shadow.normalBias = Math.max(.15, R / 2048 * 1.3); renderer.shadowMap.needsUpdate = true; }
}
const toGround = (px, py) => { const m = view.mpp, dx = (px - innerWidth / 2) * m, dy = (innerHeight / 2 - py) * m / Math.sin(view.tilt); return [view.x + dx * Math.cos(view.az) - dy * Math.sin(view.az), view.z - dx * Math.sin(view.az) - dy * Math.cos(view.az)]; };
const clampGoal = () => { goal.x = clamp(goal.x, -W / 2 + 100, W / 2 - 100); goal.z = clamp(goal.z, -H / 2 + 100, H / 2 - 100); goal.mpp = clamp(goal.mpp, MINM, MAXM); wake(); };
const zoomAt = (f, px = innerWidth / 2, py = innerHeight / 2) => { const [gx, gz] = toGround(px, py), n = clamp(goal.mpp * f, MINM, MAXM), k = n / view.mpp; goal.x = gx + (view.x - gx) * k; goal.z = gz + (view.z - gz) * k; goal.mpp = n; clampGoal(); };
const ptr = new Map(); let moved = 0;
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); if (ptr.size === 1) moved = 0; canvas.classList.add('drag'); });
canvas.addEventListener('pointermove', e => {
  const p = ptr.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; moved += Math.abs(dx) + Math.abs(dy);
  if (ptr.size === 2) {
    const o = [...ptr].find(([id]) => id !== e.pointerId)[1], d0 = Math.hypot(p[0] - o[0], p[1] - o[1]), d1 = Math.hypot(e.clientX - o[0], e.clientY - o[1]);
    const a0 = Math.atan2(p[1] - o[1], p[0] - o[0]), a1 = Math.atan2(e.clientY - o[1], e.clientX - o[0]);
    zoomAt(d0 / Math.max(d1, 1), (e.clientX + o[0]) / 2, (e.clientY + o[1]) / 2); goal.az += Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0)); Object.assign(view, goal);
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

// ---------- czas, światło, pogoda ----------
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
  if (key !== painted) { painted = key; tiles.image.data.set(makeTiles(season)); tiles.needsUpdate = true; treeCanvas.getContext('2d').putImageData(makeTrees(season, snow), 0, 0); treeTex.needsUpdate = true; }
  const overcast = clamp((cloud - .55) / .45, 0, 1);
  if (deg > -3) sunDir.set(s.e, Math.max(s.u, .62), -s.n).normalize(); else sunDir.set(-.45, .8, .35).normalize();
  sun.color.copy(day > 0 ? mix('#ff9a56', '#fff6e2', (deg - 1) / 9) : new THREE.Color('#9db4f0')); sun.intensity = (day > 0 ? .7 + 1.45 * day : 1.25) * (1 - .62 * overcast);
  sky.color.copy(mix('#7f95d8', '#e9f2ff', day)); sky.groundColor.copy(mix('#4d5a94', '#b9b7c8', day)); sky.intensity = 1.75 + (.05 + .35 * overcast) * day;
  U.uNight.value = 1 - clamp((deg + 1) / 6, 0, 1); U.uSnow.value = snow; U.uWet.value = rain > 0 ? 1 : 0; U.uCloud.value = cloud > .2 && cloud < .97 && day > .3 ? 1 : 0; U.uWind.value = state.live && state.real ? clamp(state.real.wind / 18, .2, 1.8) : .7;
  U.uLight.value.copy(sky.color).multiplyScalar(sky.intensity * .235).add(sun.color.clone().multiplyScalar(sun.intensity * .275));
  post.uniforms.uRain.value = rain; post.uniforms.uFlake.value = flake; post.uniforms.uFog.value = fog;
  scene.background = mix('#141b38', '#8fb8a0', day);
  const hm = `${String(state.sec / 3600 | 0).padStart(2, '0')}:${String(state.sec / 60 % 60 | 0).padStart(2, '0')}`;
  $('clock').textContent = hm; $('time').value = state.sec / 60 | 0;
  const w = state.real;
  $('wx').textContent = !state.live ? 'Autobusy według rozkładu na dziś' : `${hm} · ` + (w ? `${nf.format(Math.round(w.t))}°C, ${w.d}, wiatr ${Math.round(w.wind)} km/h` : 'pogoda niedostępna');
  document.querySelectorAll('#season button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.s === state.season));
  document.querySelectorAll('#weather button').forEach(b => b.setAttribute('aria-pressed', b.dataset.w === state.wx));
  document.querySelectorAll('#mode button').forEach(b => b.setAttribute('aria-pressed', (b.dataset.m === 'live') === state.live));
  $('own').hidden = state.live; wake();
}
async function pollWeather() {
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=53.46&longitude=14.45&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m,snow_depth&timezone=Europe%2FWarsaw`, { signal: AbortSignal.timeout(9000) }); if (!r.ok) throw 0;
    const c = (await r.json()).current, [d, rain, flake, fog] = WMO(c.weather_code);
    state.real = { t: c.temperature_2m, d, rain, flake, fog, cloud: c.cloud_cover / 100, wind: c.wind_speed_10m, depth: c.snow_depth || 0 };
  } catch { state.real = null; }
  apply();
}
function clockLive() { const n = new Date(); state.date = n; state.sec = n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds() + n.getMilliseconds() / 1000; }
$('mode').onclick = e => { const b = e.target.closest('button'); if (!b) return; state.live = b.dataset.m === 'live'; if (state.live) { clockLive(); pollWeather(); pollBus(); } else { state.season = seasonOf(new Date()); state.wx = state.season === 3 ? 'cloud' : 'sun'; if (state.sec < 25200 || state.sec > 61200) state.sec = 43200; } apply(); };
$('season').onclick = e => { const b = e.target.closest('button'); if (b) { state.season = +b.dataset.s; apply(); } };
$('weather').onclick = e => { const b = e.target.closest('button'); if (b) { state.wx = b.dataset.w; apply(); } };
$('time').oninput = e => { state.sec = +e.target.value * 60; apply(); };

// ---------- karty ----------
const TYPE = { residential: 'budynek mieszkalny', house: 'dom', detached: 'dom wolnostojący', semidetached_house: 'bliźniak', terrace: 'zabudowa szeregowa', apartments: 'budynek wielorodzinny', garage: 'garaż', garages: 'garaże', manufacture: 'budynek gospodarczy lub produkcyjny', service: 'budynek techniczny', outbuilding: 'budynek niemieszkalny', construction: 'w budowie', church: 'kościół', school: 'szkoła', education: 'oświata', retail: 'handel i usługi', supermarket: 'supermarket', commercial: 'usługi', office: 'biuro', warehouse: 'magazyn', industrial: 'budynek przemysłowy', shed: 'szopa', roof: 'wiata' };
const ROOF = { flat: 'płaski', shed: 'jednospadowy', gable: 'dwuspadowy', hip: 'czterospadowy' }, STAT = { wydane: 'Decyzja wydana', zgloszenie: 'Zgłoszenie bez sprzeciwu', w_toku: 'W trakcie rozpatrywania' };
const dpl = s => s ? new Date(s + 'T12:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
const card = $('card'); let cardId = 0;
function closeCard() { card.hidden = true; U.uSel.value = -1; cardId++; wake(); }
function openCard(title) { card.textContent = ''; card.hidden = false; card.scrollTop = 0; cardId++; card.append(el('h2', title)); const x = el('button', '×', 'x'); x.setAttribute('aria-label', 'Zamknij'); x.onclick = closeCard; card.append(x); }
const inRing = (g, x, z) => { let c = false; for (let i = 0, j = g.length - 2; i < g.length; j = i, i += 2) if (g[i + 1] > z !== g[j + 1] > z && x < (g[j] - g[i]) * (z - g[i + 1]) / (g[j + 1] - g[i + 1]) + g[i]) c = !c; return c; };
function parcelCard(p) {
  card.append(el('h3', `Działka ${p.n} · ${nf.format(p.area)} m²`));
  const cs = p.c.map(i => permits.cases[i]);
  for (const c of cs.slice(0, 8)) {
    const d = el('div', null, 'case'); d.append(el('i', null, c.s), el('div', c.n || c.w));
    d.append(el('div', c.s === 'wydane' ? `${STAT.wydane} ${dpl(c.b)}, wniosek z ${dpl(c.a)}` : `${STAT[c.s]}, złożone ${dpl(c.a)}`, 'm')); if (c.nr) d.append(el('div', 'Nr ' + c.nr, 'm')); card.append(d);
  }
  if (cs.length > 8) card.append(el('p', `i jeszcze ${cs.length - 8} starszych`, 'm'));
  card.append(el('p', p.b ? 'Na działce stoi już budynek wpisany do ewidencji.' : 'W ewidencji nie ma jeszcze budynku na tej działce.', 'm'));
}
function select(i, p) {
  const b = items[i]; U.uSel.value = b ? i : -1; wake(); if (!b && !p) return closeCard();
  if (b) {
    const type = TYPE[b.t] || 'budynek'; openCard(b.name || b.adr || type[0].toUpperCase() + type.slice(1)); U.uSel.value = i;
    if (b.name && b.adr) card.append(el('p', b.adr)); if (b.name || b.adr) card.append(el('p', type));
    card.append(el('p', `Wysokość ${nf.format(b.h)} m · obrys ${nf.format(b.area)} m²`), el('p', `Dach ${ROOF[b.roof]}` + (b.lv ? ` · kondygnacje: ${nf.format(b.lv)}` : '')),
      el('p', { 2024: 'Wysokość z pomiaru GUGiK, wrzesień 2024', 2022: 'Wysokość z pomiaru GUGiK, kwiecień 2022' }[b.src] || 'Nowszy niż pomiar wysokości, bryła szacunkowa', 'm'));
  } else openCard('Pozwolenia na budowę');
  if (p) parcelCard(p);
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
const index = [...items.map((b, i) => [`${b.name || ''} ${b.adr || ''}`, [b.name, b.adr].filter(Boolean).join(', '), b.c, () => select(i, permits.parcels.find(p => inRing(p.g, ...b.c)))]), ...stops.map(s => ['przystanek ' + s.n, 'Przystanek ' + s.n, [s.x, s.z], () => stopCard(s)]), ...permits.parcels.map(p => ['dzialka ' + p.n, 'Działka ' + p.n + ' (pozwolenia)', p.at, () => { if (!pf.on) $('tP').click(); select(-1, p); }])].filter(a => a[0].trim()).map(a => [fold(a[0]).split(/\s+/), ...a.slice(1)]);
$('q').oninput = () => {
  const words = fold($('q').value).split(/\s+/).filter(Boolean), ul = $('hits'); ul.textContent = ''; ul.hidden = !words.length; if (!words.length) return;
  const f = index.filter(([s]) => words.every(w => s.some(x => x.startsWith(w)))).sort((a, b) => nat.compare(a[1], b[1])).slice(0, 30);
  for (const [, label, at, go] of f) { const li = el('li'), b = el('button', label); b.onclick = () => { ul.hidden = true; goal.x = at[0]; goal.z = at[1]; goal.mpp = Math.min(goal.mpp, .1); clampGoal(); go(); }; li.append(b); ul.append(li); }
  if (!f.length) ul.append(el('p', 'Nie ma takiego adresu na mapie.'));
};
$('q').onkeydown = e => { if (e.key === 'Enter') $('hits').querySelector('button')?.click(); };
$('info').onclick = () => $('about').showModal();
const press = (id, f) => { $(id).onclick = () => { const v = $(id).getAttribute('aria-pressed') !== 'true'; $(id).setAttribute('aria-pressed', v); f(v); wake(); }; };
let showNames = true;
press('tP', v => { pf.on = v; $('permit').hidden = !v; buildPermits(); if (v && goal.mpp < .3) { goal.mpp = .5; clampGoal(); } });
press('tB', v => { routes.visible = v; }); press('tC', v => { showCars = v; }); press('tN', v => { showNames = v; });
$('from').value = pf.from; $('from').oninput = e => { pf.from = +e.target.value; buildPermits(); }; $('infra').onchange = e => { pf.infra = e.target.checked; buildPermits(); };

// ---------- podpisy: nazwa biegnie wzdłuż ulicy i wraca co kilkaset pikseli ----------
const pois = meta.pois.filter(p => !['post_office', 'bus_stop', 'bicycle_rental'].includes(p[1]));
const streets = net.streets.map(([name, main, parts]) => ({ name, main, parts: parts.map(p => { const o = []; for (let i = 0; i < p.length; i += 2) { if (i) { const n = Math.ceil(Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]) / 15); for (let k = 1; k < n; k++) { const x = p[i - 2] + (p[i] - p[i - 2]) * k / n, z = p[i - 1] + (p[i + 1] - p[i - 1]) * k / n; o.push([x, ground(x, z), z]); } } o.push([p[i], ground(p[i], p[i + 1]), p[i + 1]]); } return o; }) }));
function names() {
  ox.clearRect(0, 0, innerWidth, innerHeight); ox.lineJoin = 'round'; ox.textAlign = 'center'; ox.textBaseline = 'middle';
  const used = [], w = innerWidth, h = innerHeight, free = ps => ps.every(([x, y]) => !used.some(u => Math.abs(u[0] - x) < 26 && Math.abs(u[1] - y) < 17));
  const text = (t, x, y, a, size, fill, ink) => { ox.save(); ox.translate(x, y); ox.rotate(a); ox.font = `${size}px Jersey`; ox.lineWidth = 4; ox.strokeStyle = ink; ox.strokeText(t, 0, 0); ox.fillStyle = fill; ox.fillText(t, 0, 0); ox.restore(); };
  for (const b of badges) { const [x, y] = screen(b.x, ground(b.x, b.z) + 5, b.z); if (x < -20 || x > w + 20 || y < -20 || y > h + 20) continue; ox.font = '18px Jersey'; const lab = b.plan ? b.line + ' plan' : b.line, tw = ox.measureText(lab).width + 12, by = y - 12; ox.fillStyle = '#1e2c3e'; ox.fillRect(x - tw / 2 - 2, by - 12, tw + 4, 24); ox.fillStyle = LINEC[b.line] || '#e0533f'; ox.fillRect(x - tw / 2, by - 10, tw, 20); ox.fillStyle = '#fff'; ox.fillText(lab, x, by + 1); used.push([x, by]); }
  if (!showNames) return;
  if (view.mpp < .28) for (const [t, , x, z] of pois) { const [sx, sy] = screen(x, ground(x, z) + 9, z); if (sx < -60 || sx > w + 60 || sy < 0 || sy > h) continue; ox.font = '18px Jersey'; const tw = ox.measureText(t).width, ps = []; for (let d = -tw / 2; d <= tw / 2; d += 22) ps.push([sx + d, sy]); if (free(ps)) { used.push(...ps); text(t, sx, sy, 0, 18, '#ffe27a', '#3a2c4c'); } }
  for (const s of streets) {
    if (view.mpp > (s.main ? 2.2 : 1.05)) continue;
    const size = s.main ? 21 : 18; ox.font = `${size}px Jersey`; const tw = ox.measureText(s.name).width; let shown = 0;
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

// ---------- pętla ----------
let last = performance.now(), hashT = 0, shown = 0, minute = -1;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min((t - last) / 1000, .1); if (dt < .012 && !dirty) return; last = t;
  let d = 0;
  for (const k of ['x', 'z', 'mpp', 'az']) { const e = goal[k] - view[k], lim = k === 'mpp' ? view.mpp * .002 : k === 'az' ? .001 : view.mpp * .3; if (Math.abs(e) > lim && !calm.matches) { view[k] += e * (1 - Math.exp(-dt * 13)); d = 1; } else view[k] = goal[k]; }
  if (state.live) { clockLive(); const m = state.sec / 60 | 0; if (m !== minute) { minute = m; apply(); } } else state.sec = (state.sec + dt) % 86400;
  U.uT.value = calm.matches ? 0 : (t / 1000) % 3600; nBeam = 0;
  stepCars(calm.matches ? 0 : dt); drawBuses(dt); beams.count = nBeam; beams.instanceMatrix.needsUpdate = true;
  if (routes.visible) buildRoutes(Math.max(1, Math.pow(1.4, Math.round(Math.log(view.mpp * 3.2) / Math.log(1.4)))));
  place(); renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null); renderer.render(postScene, postCam); names();
  if (d || dirty > 0) { dirty--; clearTimeout(hashT); hashT = setTimeout(() => history.replaceState(null, '', `#x=${view.x.toFixed(0)}&z=${view.z.toFixed(0)}&m=${view.mpp.toFixed(3)}&a=${view.az.toFixed(2)}`), 400); }
}
$('sub').textContent = `gmina Dobra · ${nf.format(items.length)} budynków`;
clockLive(); buildPermits(); apply();
await Promise.all([document.fonts.load('18px Jersey', 'Aąś'), pollWeather(), pollBus()]);
setInterval(pollWeather, 6e5); setInterval(pollBus, 1e4);
requestAnimationFrame(frame); $('load').hidden = true;
