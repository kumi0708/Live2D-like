// Live2D風 パーツアニメーション ビューア
// 仕組み：各パーツ画像を細かい三角形メッシュにし、毎フレーム頂点を変形（ワープ＋骨の回転）して WebGL で描画する。
(() => {
  'use strict';

  const STORAGE_KEY = 'live2d-like-model-v2';
  const DEG = Math.PI / 180;

  // ---------- 数学ユーティリティ ----------
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  // e0 > e1 でも使える smoothstep（逆向きの減衰に使う）
  const ss = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
  const lerp = (a, b, t) => a + (b - a) * t;

  // 2D アフィン行列 [a,b,c,d,e,f] : x' = a x + c y + e,  y' = b x + d y + f
  const M = {
    id: () => [1, 0, 0, 1, 0, 0],
    mul: (m, n) => [
      m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
    ],
    tr: (x, y) => [1, 0, 0, 1, x, y],
    rot: (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, s, -s, c, 0, 0]; },
    sc: (s) => [s, 0, 0, s, 0, 0],
    rotAround: (px, py, a) => M.mul(M.tr(px, py), M.mul(M.rot(a), M.tr(-px, -py))),
    apply: (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]],
    inv: (m) => {
      const det = m[0] * m[3] - m[1] * m[2];
      const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
      return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
    }
  };

  // 点 (x,y) を中心 (px,py) まわりに ang 回転
  function rotPt(x, y, px, py, ang) {
    const c = Math.cos(ang), s = Math.sin(ang), dx = x - px, dy = y - py;
    return [px + dx * c - dy * s, py + dx * s + dy * c];
  }

  // ---------- モデル（配置）の読み込み ----------
  function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }
  function loadModel() {
    const model = deepCopy(window.DEFAULT_MODEL);
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && saved.layers) applyLayout(model, saved);
    } catch (e) { console.warn('保存データの読み込みに失敗', e); }
    return model;
  }
  // 配置情報（s, r, p, a）だけを上書きする
  function applyLayout(model, data) {
    for (const sl of data.layers || []) {
      const l = model.layers.find(x => x.id === sl.id);
      if (!l) continue;
      for (const k of ['s', 'r', 'p', 'a']) if (sl[k] !== undefined) l[k] = deepCopy(sl[k]);
    }
    if (data.rig) {
      // リグ座標も保存されていれば反映（手で JSON を編集した場合用）
      model.rig = Object.assign(model.rig, deepCopy(data.rig));
    }
  }
  function layoutJSON(model) {
    return {
      version: 1,
      layers: model.layers.map(l => ({ id: l.id, s: l.s, r: l.r, p: l.p, a: l.a })),
      rig: model.rig
    };
  }

  let model = loadModel();
  const layerMatrix = (l) => M.mul(M.tr(l.p[0], l.p[1]), M.mul(M.rot(l.r * DEG), M.mul(M.sc(l.s), M.tr(-l.a[0], -l.a[1]))));
  const layerById = (id) => model.layers.find(l => l.id === id);
  const rigPointScene = (ref) => M.apply(layerMatrix(layerById(ref.layer)), ref.pt[0], ref.pt[1]);

  // ---------- 変形（ワープ）関数：各パーツの画像座標上で頂点を動かす ----------

  // 楕円領域（目・口）の開閉と、中身（目玉）の移動
  function ellipseOp(x, y, E, open, keep, bx, by) {
    const a = E.rot * DEG, c = Math.cos(a), s = Math.sin(a);
    const dx = x - E.c[0], dy = y - E.c[1];
    let u = dx * c + dy * s, v = -dx * s + dy * c;
    const d = Math.hypot(u / E.r[0], v / E.r[1]);
    const fo = E.falloff || 1.75;
    if (d > fo + 0.05) return [x, y];
    if (bx || by) {
      const wi = ss(1.05, 0.5, d);
      u += bx * E.r[0] * 0.09 * wi;
      v -= by * E.r[1] * 0.12 * wi;
    }
    const close = 1 - open;
    if (close > 0) {
      const w = ss(fo, 1.0, d);
      const v0 = E.lid * E.r[1];
      v = v0 + (v - v0) * (1 - close * w * keep);
    }
    return [E.c[0] + u * c - v * s, E.c[1] + u * s + v * c];
  }

  // 球面に貼った絵を回すような変位（顔の向き）
  function sphereDisp(x, y, S, thx, thy, depth) {
    const u = (x - S.c[0]) / S.r[0], v = (y - S.c[1]) / S.r[1];
    const z = Math.sqrt(Math.max(0, 1 - u * u - v * v));
    return [S.r[0] * z * Math.sin(thx) * depth, -S.r[1] * z * Math.sin(thy) * depth];
  }

  // 髪の動き量を顔に合わせる係数（顔と髪で画像の倍率が違っても、画面上で depth 倍だけ動くようにする）
  let hairDepth = 1;
  function updateHairDepth() {
    const head = layerById('head'), hair = layerById('hair'), R = model.rig;
    hairDepth = R.hair.depth * (head.s * R.head.sphere.r[0]) / (hair.s * R.hair.sphere.r[0]);
  }

  const WARPS = {
    head(x, y, P, R) {
      const H = R.head;
      let q = ellipseOp(x, y, H.eyeL, P.eyeLOpen, 0.9, P.eyeBallX, P.eyeBallY);
      q = ellipseOp(q[0], q[1], H.eyeR, P.eyeROpen, 0.9, P.eyeBallX, P.eyeBallY);
      q = ellipseOp(q[0], q[1], H.mouth, P.mouthOpen, 0.88, 0, 0);
      const w = ss(H.neckFade[1], H.neckFade[0], y);
      const d = sphereDisp(x, y, H.sphere, P.angleX * DEG * 0.55, P.angleY * DEG * 0.55, 1);
      return [q[0] + d[0] * w, q[1] + d[1] * w];
    },
    hair(x, y, P, R) {
      const H = R.hair;
      const thx = P.angleX * DEG * 0.55, thy = P.angleY * DEG * 0.55;
      const L = H.tailL, Rt = H.tailR;
      const wL = ss(L.x[0], L.x[1], x) * ss(L.y[0], L.y[1], y);
      const wR = ss(Rt.x[0], Rt.x[1], x) * ss(Rt.y[0], Rt.y[1], y);
      let qx = x, qy = y;
      // ツインテールの揺れ（根元からの距離に応じて曲げる）
      const sway = P.hairSway * 0.32;
      if (wL > 0) {
        const t = clamp((y - L.root[1]) / L.len);
        [qx, qy] = rotPt(qx, qy, L.root[0], L.root[1], sway * wL * Math.pow(t, 1.3));
      }
      if (wR > 0) {
        const t = clamp((y - Rt.root[1]) / Rt.len);
        [qx, qy] = rotPt(qx, qy, Rt.root[0], Rt.root[1], sway * 0.9 * wR * Math.pow(t, 1.3));
      }
      // 前髪の揺れ
      const B = H.bangs;
      const wb = ss(B.y[0], B.y[1], y) * ss(B.x[0], B.x[0] + 40, x) * ss(B.x[1], B.x[1] - 40, x) * (1 - Math.min(1, wL + wR));
      qx += P.bangs * 12 * wb;
      // 顔の向き：ツインテールは根元と一緒に動く
      const dp = hairDepth;
      const d = sphereDisp(x, y, H.sphere, thx, thy, dp);
      const dL = sphereDisp(L.root[0], L.root[1], H.sphere, thx, thy, dp);
      const dR = sphereDisp(Rt.root[0], Rt.root[1], H.sphere, thx, thy, dp);
      const wsum = Math.min(1, wL + wR);
      const k = 1 - wsum;
      return [qx + d[0] * k + dL[0] * wL + dR[0] * wR, qy + d[1] * k + dL[1] * wL + dR[1] * wR];
    },
    body(x, y, P, R) {
      const B = R.body;
      let qx = x, qy = y;
      // 指さし手（手首を中心に回転）
      if (P.armL) {
        const A = B.armL;
        const d = Math.hypot((x - A.c[0]) / A.r[0], (y - A.c[1]) / A.r[1]);
        const w = ss(1.0, 0.55, d) * ss(A.pivot[1] + 30, A.pivot[1] - 10, y);
        if (w > 0) [qx, qy] = rotPt(qx, qy, A.pivot[0], A.pivot[1], P.armL * 0.28 * w);
      }
      // 広げた腕（手首 → 肩の順に回転）
      if (P.armR) {
        const A = B.armR;
        const vx = A.hand[0] - A.shoulder[0], vy = A.hand[1] - A.shoulder[1];
        const t = ((x - A.shoulder[0]) * vx + (y - A.shoulder[1]) * vy) / (vx * vx + vy * vy);
        const side = ss(455, 500, x);
        const w2 = ss(0.7, 0.84, t) * side;
        if (w2 > 0) [qx, qy] = rotPt(qx, qy, A.wrist[0], A.wrist[1], P.armR * 0.2 * w2);
        const w1 = ss(0.1, 0.45, t) * side;
        if (w1 > 0) [qx, qy] = rotPt(qx, qy, A.shoulder[0], A.shoulder[1], -P.armR * 0.09 * w1);
      }
      // 呼吸（胸から上が少し持ち上がる）
      qy -= P.breath * 5 * ss(B.breathY[0], B.breathY[1], y);
      // 体の向き
      const d = sphereDisp(x, y, B.sphere, P.bodyX * DEG * 0.9, 0, 1);
      return [qx + d[0], qy];
    },
    legs(x, y, P, R) {
      const S = R.legs.skirtY;
      const w = y < S[1] ? ss(S[0], S[1], y) : ss(S[2], S[1], y);
      return [x + P.skirt * 10 * w, y];
    },
    wingL(x, y, P, R) { return wingWarp(x, y, P.wing, R.wingL); },
    wingR(x, y, P, R) { return wingWarp(x, y, P.wing, R.wingR); },
    tail(x, y, P, R) {
      const T = R.tail;
      const t = clamp(Math.hypot(x - T.root[0], y - T.root[1]) / T.len);
      return rotPt(x, y, T.root[0], T.root[1], P.tail * (0.06 + 0.3 * t));
    }
  };
  function wingWarp(x, y, flap, W) {
    const t = clamp(Math.hypot(x - W.base[0], y - W.base[1]) / W.len);
    return rotPt(x, y, W.base[0], W.base[1], flap * W.dir * (0.12 + 0.38 * t));
  }

  // 骨（パーツ全体の回転・移動）
  function computeBones(P, S) {
    const root = M.tr(S.rootX, S.rootY);
    const waist = rigPointScene(model.rig.waist);
    const neck = rigPointScene(model.rig.neck);
    const body = M.mul(root, M.rotAround(waist[0], waist[1], P.bodyZ * DEG));
    const head = M.mul(body, M.mul(M.tr(0, -P.breath * 4), M.rotAround(neck[0], neck[1], P.angleZ * DEG)));
    return { root, body, head };
  }

  // ---------- WebGL ----------
  const canvas = document.getElementById('stage');
  // URL に ?capture を付けると、画面を画像として書き出せるよう描画結果を保持する
  const keepBuffer = new URLSearchParams(location.search).has('capture');
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: true, preserveDrawingBuffer: keepBuffer });
  if (!gl) { alert('WebGL が使えないブラウザです'); return; }

  const VS = `
    attribute vec2 a_pos; attribute vec2 a_uv;
    uniform vec4 u_view; varying vec2 v_uv;
    void main(){ v_uv=a_uv; gl_Position=vec4(a_pos*u_view.xy+u_view.zw,0.0,1.0); }`;
  const FS = `
    precision mediump float; varying vec2 v_uv;
    uniform sampler2D u_tex; uniform vec4 u_color; uniform float u_solid; uniform float u_opacity;
    void main(){ vec4 c=texture2D(u_tex,v_uv); gl_FragColor = mix(c, u_color, u_solid) * u_opacity; }`;
  function shader(type, src) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const loc = {
    pos: gl.getAttribLocation(prog, 'a_pos'), uv: gl.getAttribLocation(prog, 'a_uv'),
    view: gl.getUniformLocation(prog, 'u_view'), tex: gl.getUniformLocation(prog, 'u_tex'),
    color: gl.getUniformLocation(prog, 'u_color'), solid: gl.getUniformLocation(prog, 'u_solid'),
    opacity: gl.getUniformLocation(prog, 'u_opacity')
  };
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

  // ---------- パーツの準備（画像 → テクスチャ＋メッシュ） ----------
  const imageCache = {};
  function loadImage(src) {
    if (!imageCache[src]) imageCache[src] = new Promise((res, rej) => {
      const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('画像を読み込めません: ' + src)); im.src = src;
    });
    return imageCache[src];
  }

  function buildMesh(alpha, W, H, step) {
    // 不透明部分の範囲
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
      if (alpha[(y * W + x) * 4 + 3] > 4) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    x0 = Math.max(0, x0 - 4); y0 = Math.max(0, y0 - 4); x1 = Math.min(W, x1 + 4); y1 = Math.min(H, y1 + 4);
    const nx = Math.ceil((x1 - x0) / step), ny = Math.ceil((y1 - y0) / step);
    const occ = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const cx0 = x0 + i * step, cy0 = y0 + j * step;
      let hit = 0;
      for (let y = cy0; y < Math.min(H, cy0 + step) && !hit; y += 2)
        for (let x = cx0; x < Math.min(W, cx0 + step); x += 2)
          if (alpha[(y * W + x) * 4 + 3] > 4) { hit = 1; break; }
      occ[j * nx + i] = hit;
    }
    // 1マス膨らませて縁の切れを防ぐ
    const use = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      let h = 0;
      for (let dj = -1; dj <= 1 && !h; dj++) for (let di = -1; di <= 1; di++) {
        const a = i + di, b = j + dj;
        if (a >= 0 && b >= 0 && a < nx && b < ny && occ[b * nx + a]) { h = 1; break; }
      }
      use[j * nx + i] = h;
    }
    const vw = nx + 1, vh = ny + 1;
    const rest = new Float32Array(vw * vh * 2), uv = new Float32Array(vw * vh * 2);
    for (let j = 0; j < vh; j++) for (let i = 0; i < vw; i++) {
      const x = Math.min(x1, x0 + i * step), y = Math.min(y1, y0 + j * step), k = (j * vw + i) * 2;
      rest[k] = x; rest[k + 1] = y; uv[k] = x / W; uv[k + 1] = y / H;
    }
    const tri = [], lines = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (!use[j * nx + i]) continue;
      const a = j * vw + i, b = a + 1, c = a + vw, d = c + 1;
      tri.push(a, b, c, b, d, c);
      lines.push(a, b, a, c, b, d, c, d, b, c);
    }
    return { rest, uv, tri: new Uint16Array(tri), lines: new Uint16Array(lines), count: vw * vh, bbox: [x0, y0, x1, y1] };
  }

  const parts = [];
  // 見本の一枚絵（all.png）：シーン座標 (0,0)-(w,h) に貼る四角形
  let refQuad = null;
  async function prepareReference() {
    const R = model.reference;
    if (!R) return;
    let im;
    try { im = await loadImage(R.src); } catch (e) { console.warn(e.message); return; }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const mk = (target, arr) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, arr, gl.STATIC_DRAW); return b; };
    refQuad = {
      tex,
      posBuf: mk(gl.ARRAY_BUFFER, new Float32Array([0, 0, R.w, 0, 0, R.h, R.w, R.h])),
      uvBuf: mk(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1])),
      idxBuf: mk(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 1, 3, 2]))
    };
  }
  function drawReference() {
    if (!ui.ref || !refQuad) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, refQuad.posBuf);
    gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, refQuad.uvBuf);
    gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, refQuad.tex);
    gl.uniform1f(loc.solid, 0);
    gl.uniform1f(loc.opacity, ui.refOpacity);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, refQuad.idxBuf);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    gl.uniform1f(loc.opacity, 1);
  }
  async function prepareParts() {
    for (const l of model.layers) {
      const im = await loadImage(l.src);
      const W = im.naturalWidth, H = im.naturalHeight;
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const cx = cv.getContext('2d');
      if (l.crop) { const c = l.crop; cx.drawImage(im, c[0], c[1], c[2] - c[0], c[3] - c[1], c[0], c[1], c[2] - c[0], c[3] - c[1]); }
      else cx.drawImage(im, 0, 0);
      for (const e of l.erase || []) cx.clearRect(e[0], e[1], e[2] - e[0], e[3] - e[1]);
      const data = cx.getImageData(0, 0, W, H).data;
      let step = l.step || 10, mesh = buildMesh(data, W, H, step);
      while (mesh.count > 65000) { step += 2; mesh = buildMesh(data, W, H, step); }

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const mk = (target, arr, usage) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, arr, usage); return b; };
      const pos = new Float32Array(mesh.count * 2);
      parts.push({
        layer: l, W, H, data, mesh, tex, pos,
        posBuf: mk(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW),
        uvBuf: mk(gl.ARRAY_BUFFER, mesh.uv, gl.STATIC_DRAW),
        triBuf: mk(gl.ELEMENT_ARRAY_BUFFER, mesh.tri, gl.STATIC_DRAW),
        lineBuf: mk(gl.ELEMENT_ARRAY_BUFFER, mesh.lines, gl.STATIC_DRAW)
      });
    }
  }

  // ---------- カメラ ----------
  const cam = { cx: 600, cy: 950, scale: 0.5 };
  let sceneBox = [0, 0, 1200, 2000];
  function computeSceneBox() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const pt of parts) {
      const m = layerMatrix(pt.layer), b = pt.mesh.bbox;
      for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]]) {
        const q = M.apply(m, x, y);
        x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]);
      }
    }
    sceneBox = [x0, y0, x1, y1];
    fitCamera();
  }
  function fitCamera() {
    const [x0, y0, x1, y1] = sceneBox;
    const pad = 1.08;
    cam.cx = (x0 + x1) / 2; cam.cy = (y0 + y1) / 2;
    cam.scale = Math.min(canvas.width / ((x1 - x0) * pad), canvas.height / ((y1 - y0) * pad));
  }
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
    gl.viewport(0, 0, canvas.width, canvas.height);
    fitCamera();
  }
  // 画面座標(CSS px) ⇔ シーン座標
  function screenToScene(clientX, clientY) {
    const r = canvas.getBoundingClientRect(), dpr = canvas.width / r.width;
    const px = (clientX - r.left) * dpr, py = (clientY - r.top) * dpr;
    return [(px - canvas.width / 2) / cam.scale + cam.cx, (py - canvas.height / 2) / cam.scale + cam.cy];
  }
  function sceneToScreen(x, y) {
    const r = canvas.getBoundingClientRect(), dpr = canvas.width / r.width;
    return [((x - cam.cx) * cam.scale + canvas.width / 2) / dpr + r.left, ((y - cam.cy) * cam.scale + canvas.height / 2) / dpr + r.top];
  }

  // ---------- パラメータと状態 ----------
  const P = {};             // 最終的に描画に使う値
  const manual = {};        // スライダーで固定された値
  const pinned = {};
  for (const d of PARAMS) { P[d.id] = d.def; manual[d.id] = d.def; }

  const ui = {
    auto: true, follow: true, talk: false, mesh: false, edit: false, selected: 'head',
    ref: false, refOpacity: 0.5
  };

  // ばね（物理演算の簡易版）
  function spring(k, c) { return { x: 0, v: 0, k, c }; }
  function stepSpring(s, target, dt, force = 0) {
    s.v += (s.k * (target - s.x) - s.c * s.v + force) * dt;
    s.x += s.v * dt;
    return s.x;
  }
  const phys = {
    hair: spring(40, 3.2), bangs: spring(70, 6), tail: spring(18, 2.2), skirt: spring(60, 5),
    rootX: spring(60, 9), rootY: spring(90, 8)
  };

  const S = {
    t: 0, rootX: 0, rootY: 0, prevRootX: 0, prevRootY: 0,
    ax: 0, ay: 0, prevAx: 0, prevAz: 0,
    mouse: null, lastMove: -10,
    blinkT: 2, blinkPhase: -1,
    flapBurst: 0, talkT: 0, talkTarget: 1, mouth: 1,
    drag: null
  };

  function autoParams(dt) {
    const t = S.t;
    // 視線ターゲット
    let tx, ty;
    const idle = t - S.lastMove > 4 || !ui.follow || !S.mouse;
    if (idle) {
      tx = Math.sin(t * 0.37) * 10 + Math.sin(t * 0.91) * 4;
      ty = Math.sin(t * 0.29 + 1) * 6;
    } else {
      const neck = rigPointScene(model.rig.neck);
      const head = sceneToScreen(neck[0], neck[1] - 200);
      const r = canvas.getBoundingClientRect();
      tx = clamp((S.mouse[0] - head[0]) / (r.width * 0.45), -1, 1) * 30;
      ty = clamp(-(S.mouse[1] - head[1]) / (r.height * 0.45), -1, 1) * 30;
    }
    const k = Math.min(1, dt * (idle ? 1.5 : 6));
    S.ax += (tx - S.ax) * k; S.ay += (ty - S.ay) * k;

    const a = {};
    a.angleX = S.ax; a.angleY = S.ay;
    a.angleZ = -S.ax * 0.18 + Math.sin(t * 0.6) * 3;
    a.bodyX = S.ax * 0.25;
    a.bodyZ = -S.ax * 0.06 + Math.sin(t * 0.5 + 0.5) * 1.5;
    a.eyeBallX = clamp(S.ax / 25, -1, 1); a.eyeBallY = clamp(S.ay / 25, -1, 1);
    a.breath = 0.5 + 0.5 * Math.sin(t * 2 * Math.PI / 3.6);

    // まばたき
    S.blinkT -= dt;
    if (S.blinkT <= 0 && S.blinkPhase < 0) { S.blinkPhase = 0; }
    let eye = 1;
    if (S.blinkPhase >= 0) {
      S.blinkPhase += dt;
      const p = S.blinkPhase;
      eye = p < 0.07 ? 1 - p / 0.07 : p < 0.12 ? 0 : p < 0.25 ? (p - 0.12) / 0.13 : 1;
      if (p >= 0.25) { S.blinkPhase = -1; S.blinkT = 1.8 + Math.random() * 3.5; if (Math.random() < 0.2) S.blinkT = 0.15; }
    }
    a.eyeLOpen = eye; a.eyeROpen = eye;

    // 口（おしゃべりモード）
    if (ui.talk) {
      S.talkT -= dt;
      if (S.talkT <= 0) { S.talkTarget = Math.random() < 0.25 ? 0.05 : 0.3 + Math.random() * 0.7; S.talkT = 0.07 + Math.random() * 0.12; }
    } else S.talkTarget = 1;
    S.mouth += (S.talkTarget - S.mouth) * Math.min(1, dt * 18);
    a.mouthOpen = S.mouth;

    a.armL = Math.sin(t * 2.2) * 0.35;
    a.armR = Math.sin(t * 0.9 + 1) * 0.5;

    // 物理（揺れもの）
    const az = a.angleZ + a.bodyZ;
    const dAx = (S.ax - S.prevAx) / Math.max(dt, 1e-3), dAz = (az - S.prevAz) / Math.max(dt, 1e-3);
    S.prevAx = S.ax; S.prevAz = az;
    const vx = (S.rootX - S.prevRootX) / Math.max(dt, 1e-3), vy = (S.rootY - S.prevRootY) / Math.max(dt, 1e-3);
    S.prevRootX = S.rootX; S.prevRootY = S.rootY;

    a.hairSway = clamp(stepSpring(phys.hair, -az * DEG * 0.8 / 0.32, dt, vx * 0.35 + dAx * 0.6 - dAz * 0.3), -1.5, 1.5);
    a.bangs = clamp(stepSpring(phys.bangs, 0, dt, -vx * 0.6 - dAx * 1.2), -1.2, 1.2);
    a.tail = clamp(stepSpring(phys.tail, Math.sin(t * 1.3) * 0.5 - a.bodyZ * 0.05, dt, vx * 0.12 + vy * 0.05), -1.5, 1.5);
    a.skirt = clamp(stepSpring(phys.skirt, 0, dt, -vx * 0.5 - dAz * 0.5), -1, 1);

    // 羽ばたき（クリック時は激しく）
    S.flapBurst = Math.max(0, S.flapBurst - dt);
    const burst = S.flapBurst > 0 ? Math.sin(t * 22) * Math.min(1, S.flapBurst * 1.5) : 0;
    a.wing = clamp(Math.sin(t * 2.4) * 0.3 + burst - vy * 0.0008, -1, 1);
    return a;
  }

  function updateRoot(dt) {
    if (S.drag && S.drag.type === 'root') {
      S.rootX = S.drag.rx; S.rootY = S.drag.ry;
      phys.rootX.x = S.rootX; phys.rootY.x = S.rootY; phys.rootX.v = 0; phys.rootY.v = 0;
    } else {
      S.rootX = stepSpring(phys.rootX, 0, dt);
      S.rootY = stepSpring(phys.rootY, 0, dt);
    }
  }

  // ---------- 描画 ----------
  function draw() {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const sx = cam.scale * 2 / canvas.width, sy = -cam.scale * 2 / canvas.height;
    gl.uniform4f(loc.view, sx, sy, -cam.cx * sx, -cam.cy * sy);
    gl.uniform1i(loc.tex, 0);
    gl.uniform1f(loc.opacity, 1);
    gl.activeTexture(gl.TEXTURE0);

    const bones = computeBones(P, S);
    const R = model.rig;
    updateHairDepth();
    for (const pt of parts) {
      const l = pt.layer, warp = WARPS[l.id];
      const m = M.mul(bones[l.bone] || bones.root, layerMatrix(l));
      const rest = pt.mesh.rest, pos = pt.pos;
      for (let i = 0, n = pt.mesh.count * 2; i < n; i += 2) {
        let x = rest[i], y = rest[i + 1];
        if (warp && !ui.edit) { const q = warp(x, y, P, R); x = q[0]; y = q[1]; }
        pos[i] = m[0] * x + m[2] * y + m[4];
        pos[i + 1] = m[1] * x + m[3] * y + m[5];
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, pt.posBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);
      gl.enableVertexAttribArray(loc.pos);
      gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, pt.uvBuf);
      gl.enableVertexAttribArray(loc.uv);
      gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, pt.tex);

      gl.uniform1f(loc.solid, 0);
      gl.uniform4f(loc.color, 0, 0, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pt.triBuf);
      gl.drawElements(gl.TRIANGLES, pt.mesh.tri.length, gl.UNSIGNED_SHORT, 0);

      if (ui.mesh || (ui.edit && l.id === ui.selected)) {
        gl.uniform1f(loc.solid, 1);
        const sel = ui.edit && l.id === ui.selected;
        gl.uniform4f(loc.color, sel ? 0.1 : 0.0, sel ? 0.55 : 0.6, sel ? 1.0 : 0.9, sel ? 0.35 : 0.28);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pt.lineBuf);
        gl.drawElements(gl.LINES, pt.mesh.lines.length, gl.UNSIGNED_SHORT, 0);
      }
    }
    drawReference();
    drawOverlay();
  }

  // 編集モードの目印（2D キャンバス）
  const overlay = document.getElementById('overlay');
  const octx = overlay.getContext('2d');
  function drawOverlay() {
    if (overlay.width !== canvas.width || overlay.height !== canvas.height) { overlay.width = canvas.width; overlay.height = canvas.height; }
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (!ui.edit) return;
    const toPx = (x, y) => [(x - cam.cx) * cam.scale + canvas.width / 2, (y - cam.cy) * cam.scale + canvas.height / 2];
    const dpr = canvas.width / canvas.getBoundingClientRect().width;
    const mark = (pt, color, label) => {
      const [x, y] = toPx(pt[0], pt[1]);
      octx.strokeStyle = color; octx.fillStyle = color; octx.lineWidth = 2 * dpr;
      octx.beginPath(); octx.arc(x, y, 6 * dpr, 0, Math.PI * 2); octx.stroke();
      octx.beginPath(); octx.moveTo(x - 10 * dpr, y); octx.lineTo(x + 10 * dpr, y); octx.moveTo(x, y - 10 * dpr); octx.lineTo(x, y + 10 * dpr); octx.stroke();
      octx.font = `${12 * dpr}px sans-serif`; octx.fillText(label, x + 9 * dpr, y - 8 * dpr);
    };
    mark(rigPointScene(model.rig.neck), '#ff4f9a', '首');
    mark(rigPointScene(model.rig.waist), '#ff9f1a', '腰');
    const l = layerById(ui.selected);
    mark(l.p, '#1a8cff', '基準点');
  }

  // ---------- メインループ ----------
  let last = performance.now();
  // 1コマ分の更新と描画（dt 秒進める）
  function tick(dt) {
    S.t += dt;
    updateRoot(dt);
    const a = autoParams(dt);
    for (const d of PARAMS) {
      if (ui.edit) P[d.id] = d.def;
      else if (!ui.auto || pinned[d.id]) P[d.id] = manual[d.id];
      else P[d.id] = a[d.id] !== undefined ? a[d.id] : d.def;
    }
    draw();
  }
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (!ui.paused) { tick(dt); syncSliders(); }
    requestAnimationFrame(frame);
  }

  // ---------- UI ----------
  const $ = (id) => document.getElementById(id);
  const sliderEls = {};
  function buildSliders() {
    const box = $('params');
    for (const d of PARAMS) {
      const row = document.createElement('label');
      row.className = 'param';
      const stepv = (d.max - d.min) / 200;
      row.innerHTML = `<span class="pname">${d.name}</span><input type="range" min="${d.min}" max="${d.max}" step="${stepv}" value="${d.def}"><span class="pval"></span>`;
      const input = row.querySelector('input'), val = row.querySelector('.pval');
      input.addEventListener('input', () => {
        manual[d.id] = parseFloat(input.value); pinned[d.id] = true; row.classList.add('pinned');
      });
      row.addEventListener('dblclick', () => { pinned[d.id] = false; row.classList.remove('pinned'); });
      box.appendChild(row);
      sliderEls[d.id] = { row, input, val };
    }
  }
  let syncCount = 0;
  function syncSliders() {
    if ((syncCount++ % 3) !== 0) return;
    for (const d of PARAMS) {
      const e = sliderEls[d.id];
      if (document.activeElement !== e.input) e.input.value = P[d.id];
      e.val.textContent = (Math.abs(d.max) >= 10 ? P[d.id].toFixed(0) : P[d.id].toFixed(2));
    }
  }
  function unpinAll() {
    for (const d of PARAMS) { pinned[d.id] = false; sliderEls[d.id].row.classList.remove('pinned'); manual[d.id] = P[d.id]; }
  }

  function bindToggle(id, key, onChange) {
    const el = $(id);
    el.checked = ui[key];
    el.addEventListener('change', () => { ui[key] = el.checked; onChange && onChange(); });
  }

  function refreshEditFields() {
    const l = layerById(ui.selected);
    $('f-s').value = l.s.toFixed(3); $('f-r').value = l.r.toFixed(1);
    $('f-px').value = l.p[0].toFixed(1); $('f-py').value = l.p[1].toFixed(1);
  }
  function saveLayout() { localStorage.setItem(STORAGE_KEY, JSON.stringify(layoutJSON(model))); }

  function setupUI() {
    buildSliders();
    bindToggle('t-auto', 'auto', () => { if (!ui.auto) for (const d of PARAMS) manual[d.id] = P[d.id]; });
    bindToggle('t-follow', 'follow');
    bindToggle('t-talk', 'talk');
    bindToggle('t-mesh', 'mesh');
    bindToggle('t-ref', 'ref');
    $('f-refop').addEventListener('input', (e) => { ui.refOpacity = parseFloat(e.target.value); });
    bindToggle('t-edit', 'edit', () => { document.body.classList.toggle('editing', ui.edit); refreshEditFields(); });
    $('b-unpin').addEventListener('click', unpinAll);
    $('b-react').addEventListener('click', react);

    const sel = $('f-layer');
    for (const l of model.layers) { const o = document.createElement('option'); o.value = l.id; o.textContent = l.name; sel.appendChild(o); }
    sel.value = ui.selected;
    sel.addEventListener('change', () => { ui.selected = sel.value; refreshEditFields(); });
    for (const [id, fn] of [
      ['f-s', (l, v) => l.s = v], ['f-r', (l, v) => l.r = v],
      ['f-px', (l, v) => l.p[0] = v], ['f-py', (l, v) => l.p[1] = v]
    ]) $(id).addEventListener('input', (e) => { const v = parseFloat(e.target.value); if (!isNaN(v)) { fn(layerById(ui.selected), v); saveLayout(); } });

    $('b-export').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(layoutJSON(model), null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'model-layout.json'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('b-import').addEventListener('click', () => $('f-file').click());
    $('f-file').addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { applyLayout(model, JSON.parse(await f.text())); saveLayout(); refreshEditFields(); computeSceneBox(); }
      catch (err) { alert('JSON を読み込めませんでした: ' + err.message); }
      e.target.value = '';
    });
    $('b-reset').addEventListener('click', () => {
      if (!confirm('配置を初期状態に戻しますか？')) return;
      localStorage.removeItem(STORAGE_KEY);
      const def = deepCopy(window.DEFAULT_MODEL);
      applyLayout(model, { layers: def.layers, rig: def.rig });
      refreshEditFields(); computeSceneBox();
    });
    $('b-fit').addEventListener('click', computeSceneBox);
    $('b-panel').addEventListener('click', () => document.body.classList.toggle('panel-hidden'));

    // ポインター操作
    canvas.addEventListener('pointermove', (e) => {
      S.mouse = [e.clientX, e.clientY]; S.lastMove = S.t;
      if (!S.drag) return;
      const [x, y] = screenToScene(e.clientX, e.clientY);
      const dx = x - S.drag.sx, dy = y - S.drag.sy;
      if (Math.hypot(dx, dy) * cam.scale > 6) S.drag.moved = true;
      if (S.drag.type === 'layer') {
        const l = layerById(ui.selected);
        l.p[0] = S.drag.p0[0] + dx; l.p[1] = S.drag.p0[1] + dy;
        refreshEditFields();
      } else if (S.drag.moved) {
        S.drag.rx = S.drag.r0[0] + dx; S.drag.ry = S.drag.r0[1] + dy;
      }
    });
    window.addEventListener('pointermove', (e) => { S.mouse = [e.clientX, e.clientY]; S.lastMove = S.t; });
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = screenToScene(e.clientX, e.clientY);
      if (ui.edit) {
        const hit = pickLayer(x, y);
        if (!hit) return;  // 何もない所では動かさない
        ui.selected = hit.id; $('f-layer').value = hit.id; refreshEditFields();
        const l = layerById(ui.selected);
        S.drag = { type: 'layer', sx: x, sy: y, p0: [l.p[0], l.p[1]] };
      } else {
        S.drag = { type: 'root', sx: x, sy: y, r0: [S.rootX, S.rootY], rx: S.rootX, ry: S.rootY, moved: false };
      }
    });
    const endDrag = () => {
      if (!S.drag) return;
      if (S.drag.type === 'layer') saveLayout();
      else if (!S.drag.moved) react();
      S.drag = null;
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('wheel', (e) => {
      if (!ui.edit) return;
      e.preventDefault();
      const l = layerById(ui.selected);
      if (e.shiftKey) l.r += (e.deltaY > 0 ? 1 : -1) * 0.5;
      else l.s *= e.deltaY > 0 ? 0.99 : 1.01;
      refreshEditFields(); saveLayout();
    }, { passive: false });
    window.addEventListener('resize', resize);
  }

  // 編集モード：クリック位置のパーツを前面から探す
  function pickLayer(x, y) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const pt = parts[i];
      const q = M.apply(M.inv(layerMatrix(pt.layer)), x, y);
      const ix = Math.round(q[0]), iy = Math.round(q[1]);
      if (ix < 0 || iy < 0 || ix >= pt.W || iy >= pt.H) continue;
      if (pt.data[(iy * pt.W + ix) * 4 + 3] > 30) return pt.layer;
    }
    return null;
  }

  // クリックしたときの反応：ぴょんと跳ねて羽ばたく
  function react() {
    phys.rootY.v -= 900;
    S.flapBurst = 1.0;
    S.blinkT = 0;
    phys.hair.v += (Math.random() - 0.5) * 6;
  }

  // ---------- 起動 ----------
  (async () => {
    try {
      setupUI();
      resize();
      await prepareParts();
      await prepareReference();
      computeSceneBox();
      refreshEditFields();
      $('loading').remove();
      requestAnimationFrame(frame);
    } catch (err) {
      console.error(err);
      $('loading').textContent = '読み込みに失敗しました：' + err.message + '（ローカルサーバー経由で開いてください）';
    }
  })();

  // デバッグ・画像書き出し用（ui.paused = true にして tick(dt) を呼ぶと、1コマずつ進めて描画できる）
  window.__live2dLike = { P, S, model, parts, ui, cam, tick, react };
})();
