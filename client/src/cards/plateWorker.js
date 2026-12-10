// (The game's copy of the shader lab's plate worker.) The clean plate: the art with its popped-out subject painted out, so the background behind a subject lifted out of
// the frame shows background, not a second copy of the subject. In a worker (patch filling takes a moment).
//
// The subject: everything nearer than the threshold in the depth map, widened a little so no fringe is left. Then the
// hole is filled one of two ways:
//   blur:  push-pull: the known colours averaged down a pyramid and pulled back up into the hole. Instant, smooth, soft.
//   patch: exemplar inpainting (after Criminisi, Pérez and Toyama): the hole filled from its edge inward, the most
//          structured, best-supported spots first, each 9x9 patch copied from the best-matching patch of real
//          background (searched among random candidates, a window round the spot, and the sources its filled
//          neighbours used, shifted). Done at a working size, then laid back over the full-size art.
// Either way the depth is filled by push-pull from the background round the hole, so the parallax treats the filled
// area as far away.
//
// in:  { id, width, height, pixels (RGBA), depth (Uint8, 0 near), dw, dh, threshold, method }
// out: { id, pixels (RGBA plate), depth (Uint8 plate, at width x height), mask (Uint8), ms }

self.onmessage = (e) => {
  const t0 = performance.now();
  const { id, width: W, height: H, pixels, depth, dw, dh, threshold, method } = e.data;
  const src = new Uint8ClampedArray(pixels);
  // the depth at the art's own size (nearest)
  const D = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = Math.min(dw - 1, Math.floor((x / W) * dw)), sy = Math.min(dh - 1, Math.floor((y / H) * dh));
    D[y * W + x] = depth[sy * dw + sx] / 255;
  }
  // the subject's mask, widened by about 1.5% of the width
  let mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) mask[i] = D[i] < threshold + 0.06 ? 1 : 0;
  mask = dilate(mask, W, H, Math.max(2, Math.round(W * 0.015)));

  // the depth behind the subject: the background's, pulled in
  const depthPlate = pushPull([D], mask, W, H)[0];
  const outDepth = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) outDepth[i] = mask[i] ? Math.max(Math.round(depthPlate[i] * 255), Math.round((threshold + 0.1) * 255)) : Math.round(D[i] * 255);

  let out;
  if (method === 'patch') out = patchFill(src, mask, W, H);
  else {
    const ch = [0, 1, 2].map((c) => { const a = new Float32Array(W * H); for (let i = 0; i < W * H; i++) a[i] = src[i * 4 + c]; return a; });
    const f = pushPull(ch, mask, W, H);
    out = new Uint8ClampedArray(src);
    for (let i = 0; i < W * H; i++) if (mask[i]) { out[i * 4] = f[0][i]; out[i * 4 + 1] = f[1][i]; out[i * 4 + 2] = f[2][i]; }
  }
  self.postMessage({ id, pixels: out.buffer, depth: outDepth, mask, ms: Math.round(performance.now() - t0) }, [out.buffer, outDepth.buffer]);
};

function dilate(m, W, H, r) {
  // separable max (a square), twice for roundness enough
  const tmp = new Uint8Array(W * H), out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (let k = -r; k <= r && !v; k++) { const xx = x + k; if (xx >= 0 && xx < W && m[y * W + xx]) v = 1; }
    tmp[y * W + x] = v;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (let k = -r; k <= r && !v; k++) { const yy = y + k; if (yy >= 0 && yy < H && tmp[yy * W + x]) v = 1; }
    out[y * W + x] = v;
  }
  return out;
}

/** push-pull hole filling for several channels at once: averaged down a pyramid by weight, pulled back up */
function pushPull(chs, mask, W, H) {
  const levels = [];
  let w = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) w[i] = mask[i] ? 0 : 1;
  let cur = { w, c: chs.map((a) => a.map((v, i) => v * w[i])), W, H };
  levels.push(cur);
  while (cur.W > 1 || cur.H > 1) {
    const nW = Math.max(1, Math.ceil(cur.W / 2)), nH = Math.max(1, Math.ceil(cur.H / 2));
    const nw = new Float32Array(nW * nH), nc = chs.map(() => new Float32Array(nW * nH));
    for (let y = 0; y < cur.H; y++) for (let x = 0; x < cur.W; x++) {
      const i = y * cur.W + x, j = (y >> 1) * nW + (x >> 1);
      nw[j] += cur.w[i];
      for (let k = 0; k < chs.length; k++) nc[k][j] += cur.c[k][i];
    }
    cur = { w: nw, c: nc, W: nW, H: nH };
    levels.push(cur);
  }
  // normalise each level (premultiplied sums to colours), then fill each level's gaps from the one above
  for (const L of levels) for (let i = 0; i < L.w.length; i++) if (L.w[i] > 0) for (const c of L.c) c[i] /= L.w[i];
  for (let l = levels.length - 2; l >= 0; l--) {
    const L = levels[l], U = levels[l + 1];
    for (let y = 0; y < L.H; y++) for (let x = 0; x < L.W; x++) {
      const i = y * L.W + x;
      const a = Math.min(1, L.w[i]);
      if (a >= 1) continue;
      // bilinear from the coarser level
      const fx = Math.min(U.W - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), fy = Math.min(U.H - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(U.W - 1, x0 + 1), y1 = Math.min(U.H - 1, y0 + 1);
      const tx = fx - x0, ty = fy - y0;
      for (let k = 0; k < L.c.length; k++) {
        const u = U.c[k];
        const v = (u[y0 * U.W + x0] * (1 - tx) + u[y0 * U.W + x1] * tx) * (1 - ty) + (u[y1 * U.W + x0] * (1 - tx) + u[y1 * U.W + x1] * tx) * ty;
        L.c[k][i] = L.c[k][i] * a + v * (1 - a);
      }
      L.w[i] = 1;
    }
  }
  return levels[0].c;
}

/** exemplar inpainting at a working size, laid back over the full-size art */
function patchFill(src, maskFull, W, H) {
  const k = Math.min(1, 300 / W);
  const w = Math.max(16, Math.round(W * k)), h = Math.max(16, Math.round(H * k));
  // the working copy: colours (Lab-ish: plain RGB is fine for matching paint) and the hole
  const img = new Float32Array(w * h * 3), hole = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor((x / w) * W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) / w) * W));
    const y0 = Math.floor((y / h) * H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) / h) * H));
    let r = 0, g = 0, b = 0, n = 0, m = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const i = yy * W + xx;
      r += src[i * 4]; g += src[i * 4 + 1]; b += src[i * 4 + 2]; n++;
      m |= maskFull[i];
    }
    const j = y * w + x;
    img[j * 3] = r / n; img[j * 3 + 1] = g / n; img[j * 3 + 2] = b / n;
    hole[j] = m;
  }
  const P = 4; // patch half size: 9x9
  const conf = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) conf[i] = hole[i] ? 0 : 1;
  // where each filled pixel was copied from (for coherent search)
  const from = new Int32Array(w * h).fill(-1);
  const lum = (i) => img[i * 3] * 0.3 + img[i * 3 + 1] * 0.59 + img[i * 3 + 2] * 0.11;
  // candidate sources: patch centres whose whole patch is known background
  const okSrc = new Uint8Array(w * h);
  const sources = [];
  for (let y = P; y < h - P; y++) for (let x = P; x < w - P; x++) {
    let ok = 1;
    for (let dy = -P; dy <= P && ok; dy++) for (let dx = -P; dx <= P; dx++) if (hole[(y + dy) * w + x + dx]) { ok = 0; break; }
    if (ok) { okSrc[y * w + x] = 1; sources.push(y * w + x); }
  }
  let left = 0;
  for (let i = 0; i < w * h; i++) left += hole[i];
  const holeOrig = hole.slice();
  if (!sources.length) return src;
  let seed = 1234567;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const isFront = (x, y) => {
    if (!hole[y * w + x]) return false;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && !hole[yy * w + xx]) return true;
    }
    return false;
  };
  let guard = 0;
  while (left > 0 && guard++ < 20000) {
    // the front's highest-priority spot: confidence (how much of its patch is known) x data (how strongly an edge
    // runs into the hole there, so lines continue first)
    let best = -1, bestP = -1, bestC = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!isFront(x, y)) continue;
      let c = 0, n = 0;
      for (let dy = -P; dy <= P; dy++) for (let dx = -P; dx <= P; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        c += conf[yy * w + xx]; n++;
      }
      c /= n;
      // the known neighbourhood's gradient strength
      let g = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= h - 1) continue;
        const i = yy * w + xx;
        if (hole[i] || hole[i + 1] || hole[i - 1] || hole[i + w] || hole[i - w]) continue;
        g = Math.max(g, Math.abs(lum(i + 1) - lum(i - 1)) + Math.abs(lum(i + w) - lum(i - w)));
      }
      const pr = c * (0.15 + g / 255);
      if (pr > bestP) { bestP = pr; best = y * w + x; bestC = c; }
    }
    if (best < 0) break;
    const tx = best % w, ty = (best / w) | 0;
    // candidates: random sources, a strided window round the spot, and coherent ones (a filled or known neighbour's
    // source, shifted by the offset)
    const cands = [];
    for (let i = 0; i < 260; i++) cands.push(sources[(rand() * sources.length) | 0]);
    const R = 40;
    for (let dy = -R; dy <= R; dy += 3) for (let dx = -R; dx <= R; dx += 3) {
      const xx = tx + dx, yy = ty + dy;
      if (xx >= P && yy >= P && xx < w - P && yy < h - P && okSrc[yy * w + xx]) cands.push(yy * w + xx);
    }
    for (let dy = -P; dy <= P; dy++) for (let dx = -P; dx <= P; dx++) {
      const xx = tx + dx, yy = ty + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const f = from[yy * w + xx];
      if (f < 0) continue;
      const sx = (f % w) - dx, sy = ((f / w) | 0) - dy;
      if (sx >= P && sy >= P && sx < w - P && sy < h - P && okSrc[sy * w + sx]) cands.push(sy * w + sx);
    }
    let bestS = -1, bestD = Infinity;
    for (const s of cands) {
      const sx = s % w, sy = (s / w) | 0;
      let d = 0, n = 0;
      for (let dy = -P; dy <= P && d < bestD; dy++) for (let dx = -P; dx <= P; dx++) {
        const xx = tx + dx, yy = ty + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const i = yy * w + xx;
        if (hole[i]) continue;
        const j = (sy + dy) * w + sx + dx;
        const dr = img[i * 3] - img[j * 3], dg = img[i * 3 + 1] - img[j * 3 + 1], db = img[i * 3 + 2] - img[j * 3 + 2];
        d += dr * dr + dg * dg + db * db;
        n++;
      }
      if (n && d / n < bestD) { bestD = d / n; bestS = s; }
    }
    if (bestS < 0) bestS = sources[(rand() * sources.length) | 0];
    const sx = bestS % w, sy = (bestS / w) | 0;
    // copy the patch's unknown pixels, carrying the confidence
    for (let dy = -P; dy <= P; dy++) for (let dx = -P; dx <= P; dx++) {
      const xx = tx + dx, yy = ty + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const i = yy * w + xx;
      if (!hole[i]) continue;
      const j = (sy + dy) * w + sx + dx;
      img[i * 3] = img[j * 3]; img[i * 3 + 1] = img[j * 3 + 1]; img[i * 3 + 2] = img[j * 3 + 2];
      conf[i] = bestC;
      from[i] = j;
      hole[i] = 0;
      left--;
    }
  }
  // refine: a few rounds of nearest-patch voting (Wexler, Shechtman and Irani): every 7x7 patch touching the hole
  // looks up its best-matching patch of real background (keeping what it found last round, trying its neighbours'
  // matches shifted, and some at random), and each hole pixel becomes the average of what all the patches over it
  // say it is. The texture stays; the copied patches' seams dissolve.
  const Q = 3;
  const targets = [];
  for (let y = Q; y < h - Q; y++) for (let x = Q; x < w - Q; x++) {
    let touch = 0;
    for (let dy = -Q; dy <= Q && !touch; dy++) for (let dx = -Q; dx <= Q; dx++) if (holeOrig[(y + dy) * w + x + dx]) { touch = 1; break; }
    if (touch) targets.push(y * w + x);
  }
  const nn = new Int32Array(w * h).fill(-1);
  const ssd = (t, s, cap) => {
    let d = 0;
    for (let dy = -Q; dy <= Q; dy++) {
      for (let dx = -Q; dx <= Q; dx++) {
        const i = t + dy * w + dx, j = s + dy * w + dx;
        const dr = img[i * 3] - img[j * 3], dg = img[i * 3 + 1] - img[j * 3 + 1], db = img[i * 3 + 2] - img[j * 3 + 2];
        d += dr * dr + dg * dg + db * db;
      }
      if (d > cap) return d;
    }
    return d;
  };
  const acc = new Float32Array(w * h * 4);
  for (let iter = 0; iter < 4; iter++) {
    for (const t of targets) {
      const tx = t % w, ty = (t / w) | 0;
      let best = nn[t] >= 0 ? nn[t] : from[t] >= 0 && okSrc[from[t]] ? from[t] : sources[(rand() * sources.length) | 0];
      let bestD = ssd(t, best, Infinity);
      const tryS = (s) => {
        if (s < 0 || !okSrc[s]) return;
        const d = ssd(t, s, bestD);
        if (d < bestD) { bestD = d; best = s; }
      };
      // neighbours' matches, shifted (coherence)
      for (const o of [1, -1, w, -w]) { const m = nn[t + o]; if (m >= 0) tryS(m - o); }
      // and random ones: anywhere, then ever closer round the best so far
      for (let k = 0; k < 12; k++) tryS(sources[(rand() * sources.length) | 0]);
      for (let r = Math.max(w, h) >> 2; r >= 2; r >>= 1) {
        const bx = best % w, by = (best / w) | 0;
        const sx = Math.round(bx + (rand() * 2 - 1) * r), sy = Math.round(by + (rand() * 2 - 1) * r);
        if (sx >= P && sy >= P && sx < w - P && sy < h - P) tryS(sy * w + sx);
      }
      nn[t] = best;
      void tx; void ty;
    }
    acc.fill(0);
    for (const t of targets) {
      const s = nn[t];
      for (let dy = -Q; dy <= Q; dy++) for (let dx = -Q; dx <= Q; dx++) {
        const i = t + dy * w + dx;
        if (!holeOrig[i]) continue;
        const j = s + dy * w + dx;
        acc[i * 4] += img[j * 3]; acc[i * 4 + 1] += img[j * 3 + 1]; acc[i * 4 + 2] += img[j * 3 + 2]; acc[i * 4 + 3] += 1;
      }
    }
    for (let i = 0; i < w * h; i++) {
      if (!holeOrig[i] || !acc[i * 4 + 3]) continue;
      img[i * 3] = acc[i * 4] / acc[i * 4 + 3]; img[i * 3 + 1] = acc[i * 4 + 1] / acc[i * 4 + 3]; img[i * 3 + 2] = acc[i * 4 + 2] / acc[i * 4 + 3];
    }
  }

  // back to full size: the filled working copy, upsampled (bilinear) inside the hole, the original outside; a
  // little of the original's fine grain (a high-pass of a nearby known area would be better) is left out
  const out = new Uint8ClampedArray(src);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!maskFull[i]) continue;
    const fx = Math.min(w - 1, Math.max(0, (x + 0.5) * k - 0.5)), fy = Math.min(h - 1, Math.max(0, (y + 0.5) * k - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
    const ax = fx - x0, ay = fy - y0;
    for (let c = 0; c < 3; c++) {
      const v = (img[(y0 * w + x0) * 3 + c] * (1 - ax) + img[(y0 * w + x1) * 3 + c] * ax) * (1 - ay)
        + (img[(y1 * w + x0) * 3 + c] * (1 - ax) + img[(y1 * w + x1) * 3 + c] * ax) * ay;
      out[i * 4 + c] = v;
    }
  }
  return out;
}
