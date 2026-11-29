/**
 * Retouch Studio: Contour Tone Boundary Mapping (pure logic, no DOM).
 *
 * Draws a broken (dashed) line around each genuinely SHADED area of the photo, as a tattoo artist marks
 * shading zones on a stencil:
 *   dark tones  -> red
 *   mid tones   -> orange
 *   light tones -> yellow
 *
 * The result is a separate transparent layer. The stencil's own pixels are never read or changed.
 *
 * Rules (these are the product requirements; each has a test):
 *  1. White paper / empty background is never marked.
 *  2. A tone only gets lines if the photo really has that tone. Nothing is forced to show all three colours.
 *  3. A region that is most of the picture is the FORM itself, not a shaded patch, so it gets no line.
 *  4. Specks and slivers are ignored. One clean line per region, smoothed so dashes flow.
 *
 * "Shaded" means darker than the lit surface right around it, not "dark in absolute terms". That is how an artist
 * reads a face: a dark-haired subject is not "all shading", but a shadow under a cheekbone is.
 */

export type ToneBand = "dark" | "mid" | "light";

export const TONE_COLORS: Record<ToneBand, [number, number, number]> = {
  dark: [214, 40, 40], // red
  mid: [245, 130, 20], // orange
  light: [250, 200, 0], // yellow
};

export const TONE_LABELS: Record<ToneBand, string> = {
  dark: "Dark tones (red)",
  mid: "Mid tones (orange)",
  light: "Light tones (yellow)",
};

export interface ToneBoundaryOptions {
  /** Shade depth (0..255) where light / mid / dark begin. */
  thresholds: [number, number, number];
  /** A region larger than this share of the canvas is the form itself and is not circled. */
  maxRegionFrac: number;
  /** A region smaller than this share of the canvas is a speck and is ignored. */
  minRegionFrac: number;
  /** Photo pixels at or above this grey are paper / backdrop and are never marked. */
  whiteCut: number;
}

export const DEFAULT_OPTIONS: ToneBoundaryOptions = {
  thresholds: [34, 62, 98],
  maxRegionFrac: 0.22,
  minRegionFrac: 0.004,
  whiteCut: 238,
};

export interface ToneBoundaryResult {
  /** RGBA, width*height*4. Transparent except for the dashes. */
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  /** Number of circled regions per tone. A tone with 0 draws nothing. */
  regions: Record<ToneBand, number>;
  /** Share of the canvas covered by dashes, 0..100. */
  coveragePct: number;
}

/* ------------------------------------------------------------------ helpers -- */

/** Separable box blur (3 passes ~ gaussian). In-place safe via ping-pong buffers. */
function blur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  let a = src;
  let b = new Float32Array(w * h);
  const pass = (from: Float32Array, to: Float32Array, horizontal: boolean) => {
    const len = horizontal ? w : h;
    const lines = horizontal ? h : w;
    const inv = 1 / (2 * r + 1);
    for (let l = 0; l < lines; l++) {
      const at = (i: number) => (horizontal ? l * w + i : i * w + l);
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += from[at(Math.min(len - 1, Math.max(0, i)))];
      for (let i = 0; i < len; i++) {
        to[at(i)] = sum * inv;
        sum += from[at(Math.min(len - 1, i + r + 1))] - from[at(Math.max(0, i - r))];
      }
    }
  };
  for (let n = 0; n < 3; n++) {
    pass(a, b, true);
    pass(b, a === src ? (a = new Float32Array(w * h)) : a, false);
    // after the vertical pass the result is in `a`; reuse b as scratch next round
    const t = a;
    a = a === src ? t : a;
  }
  return a;
}

/** Grey-level dilation with a square window (separable max filter). */
function dilateMax(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity;
      for (let k = -r; k <= r; k++) m = Math.max(m, src[y * w + Math.min(w - 1, Math.max(0, x + k))]);
      tmp[y * w + x] = m;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity;
      for (let k = -r; k <= r; k++) m = Math.max(m, tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]);
      out[y * w + x] = m;
    }
  }
  return out;
}

/** Binary erosion then dilation (opening) or the reverse (closing), 4-neighbour, `iters` steps. */
function morph(mask: Uint8Array, w: number, h: number, iters: number, grow: boolean): Uint8Array {
  let cur = mask;
  for (let n = 0; n < iters; n++) {
    const next = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const c = cur[i];
        const u = y > 0 ? cur[i - w] : c;
        const d = y < h - 1 ? cur[i + w] : c;
        const l = x > 0 ? cur[i - 1] : c;
        const rr = x < w - 1 ? cur[i + 1] : c;
        next[i] = grow ? (c | u | d | l | rr ? 1 : 0) : c & u & d & l & rr ? 1 : 0;
      }
    }
    cur = next;
  }
  return cur;
}

/** Connected components (8-neighbour). Returns label image and sizes (index = label). */
function label(mask: Uint8Array, w: number, h: number): { labels: Int32Array; sizes: number[] } {
  const labels = new Int32Array(w * h);
  const sizes: number[] = [0];
  const stack: number[] = [];
  let next = 0;
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || labels[s]) continue;
    next++;
    let count = 0;
    stack.push(s);
    labels[s] = next;
    while (stack.length) {
      const i = stack.pop() as number;
      count++;
      const x = i % w;
      const y = (i / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (mask[j] && !labels[j]) {
            labels[j] = next;
            stack.push(j);
          }
        }
      }
    }
    sizes.push(count);
  }
  return { labels, sizes };
}

/** Fill interior holes: flood the outside from the border, everything not reached is inside. */
function fillHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!mask[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const i = stack.pop() as number;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

/** The backdrop = near-white pixels connected to the image border. Everything else is the subject. */
export function subjectMask(grey: Float32Array, w: number, h: number, whiteCut: number): Uint8Array {
  const white = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) white[i] = grey[i] >= whiteCut ? 1 : 0;
  const { labels } = label(white, w, h);
  const touching = new Set<number>();
  for (let x = 0; x < w; x++) {
    touching.add(labels[x]);
    touching.add(labels[(h - 1) * w + x]);
  }
  for (let y = 0; y < h; y++) {
    touching.add(labels[y * w]);
    touching.add(labels[y * w + w - 1]);
  }
  touching.delete(0);
  const subj = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) subj[i] = touching.has(labels[i]) ? 0 : 1;
  return fillHoles(morph(morph(subj, w, h, 2, false), w, h, 2, true), w, h);
}

/**
 * How much darker each subject pixel is than the lit surface around it (0..255). A uniformly dark form scores low
 * (it matches its own surroundings); a shadow inside a lit form scores high. Background pixels score 0.
 */
export function shadeDepth(grey: Float32Array, subj: Uint8Array, w: number, h: number): Float32Array {
  const s = Math.max(w, h);
  const masked = new Float32Array(w * h);
  const subjectGrey: number[] = [];
  for (let i = 0; i < w * h; i++) {
    masked[i] = subj[i] ? grey[i] : 0;
    if (subj[i]) subjectGrey.push(grey[i]);
  }
  // Two estimates of "how bright is the lit surface here", and we take the brighter:
  //  - LOCAL: the brightest subject pixel nearby. Follows lighting that changes across the form (a gradient), but a
  //    shadow wider than its window looks "lit" in the middle because the window only sees more shadow.
  //  - GLOBAL: a high percentile (90th) of the whole subject. Catches shadows of any width, but cannot follow a gradient.
  // The brighter of the two keeps wide shadows filled AND keeps a uniformly dark form (hair, a dark garment) at depth 0.
  const local = blur(dilateMax(masked, w, h, Math.max(2, Math.round(s * 0.12))), w, h, Math.max(2, s / 48));
  subjectGrey.sort((a, b) => a - b);
  const globalLit = subjectGrey.length ? subjectGrey[Math.floor(subjectGrey.length * 0.9)] : 0;
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!subj[i]) continue;
    out[i] = Math.min(255, Math.max(0, Math.max(local[i], globalLit) - grey[i]));
  }
  return out;
}

/** Walk a closed contour and mark dashes along it. Returns the points that are "on". */
function dashContour(pts: Array<[number, number]>, dash: number, gap: number): Array<[[number, number], [number, number]]> {
  const n = pts.length;
  const k = Math.max(5, Math.floor(n / 40)) | 1;
  const half = k >> 1;
  const sx: number[] = [];
  const sy: number[] = [];
  for (let i = 0; i < n; i++) {
    let ax = 0;
    let ay = 0;
    for (let j = -half; j <= half; j++) {
      const p = pts[(i + j + n) % n];
      ax += p[0];
      ay += p[1];
    }
    sx.push(ax / k);
    sy.push(ay / k);
  }
  const period = dash + gap;
  const segs: Array<[[number, number], [number, number]]> = [];
  let arc = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const len = Math.hypot(sx[j] - sx[i], sy[j] - sy[i]);
    if (arc % period < dash && (arc + len) % period < dash + 1e-9 + len) segs.push([[sx[i], sy[i]], [sx[j], sy[j]]]);
    arc += len;
  }
  return segs;
}

/** Outer boundary of every component, as ordered point lists (Moore neighbour tracing). */
function traceOuter(labels: Int32Array, keep: Set<number>, w: number, h: number): Array<Array<[number, number]>> {
  const dirs: Array<[number, number]> = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const inside = (x: number, y: number, l: number) => x >= 0 && y >= 0 && x < w && y < h && labels[y * w + x] === l;
  const contours: Array<Array<[number, number]>> = [];
  for (const l of keep) {
    let sx = -1;
    let sy = -1;
    for (let i = 0; i < w * h && sx < 0; i++) if (labels[i] === l) {
      sx = i % w;
      sy = (i / w) | 0;
    }
    if (sx < 0) continue;
    const pts: Array<[number, number]> = [];
    let x = sx;
    let y = sy;
    let d = 6;
    const limit = w * h * 2;
    for (let step = 0; step < limit; step++) {
      pts.push([x, y]);
      let found = false;
      for (let t = 0; t < 8; t++) {
        const nd = (d + 6 + t) % 8;
        const nx = x + dirs[nd][0];
        const ny = y + dirs[nd][1];
        if (inside(nx, ny, l)) {
          x = nx;
          y = ny;
          d = nd;
          found = true;
          break;
        }
      }
      if (!found || (x === sx && y === sy && pts.length > 2)) break;
    }
    if (pts.length >= 70) contours.push(pts);
  }
  return contours;
}

function stamp(rgba: Uint8ClampedArray, w: number, h: number, ax: number, ay: number, bx: number, by: number, width: number, c: [number, number, number]): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
  const r = Math.max(0.5, width / 2);
  for (let s = 0; s <= steps; s++) {
    const px = ax + ((bx - ax) * s) / steps;
    const py = ay + ((by - ay) * s) / steps;
    for (let y = Math.floor(py - r); y <= Math.ceil(py + r); y++) {
      for (let x = Math.floor(px - r); x <= Math.ceil(px + r); x++) {
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const dd = Math.hypot(x - px, y - py);
        if (dd > r) continue;
        const a = Math.round(255 * Math.min(1, Math.max(0, r + 0.5 - dd)));
        const i = (y * w + x) * 4;
        if (a > rgba[i + 3]) {
          rgba[i] = c[0];
          rgba[i + 1] = c[1];
          rgba[i + 2] = c[2];
          rgba[i + 3] = a;
        }
      }
    }
  }
}

/* --------------------------------------------------------------------- main -- */

/**
 * @param grey  photo as grey levels 0..255, already resampled to width x height (the stencil's size)
 */
export function computeToneBoundaries(
  grey: Float32Array,
  width: number,
  height: number,
  options: Partial<ToneBoundaryOptions> = {},
): ToneBoundaryResult {
  const o: ToneBoundaryOptions = { ...DEFAULT_OPTIONS, ...options };
  const w = width;
  const h = height;
  const sc = Math.max(w, h) / 1000;
  const smooth = blur(grey, w, h, Math.max(2, sc * 5));
  const subj = subjectMask(smooth, w, h, o.whiteCut);
  const depth = shadeDepth(smooth, subj, w, h);
  const dash = Math.max(6, Math.round(11 * sc));
  const gap = Math.max(5, Math.round(8 * sc));
  const lineW = Math.max(2, 2.2 * sc);
  const rgba = new Uint8ClampedArray(w * h * 4);
  const regions: Record<ToneBand, number> = { dark: 0, mid: 0, light: 0 };
  const [t0, t1, t2] = o.thresholds;
  const bands: Array<[ToneBand, number, number]> = [
    ["light", t0, t1],
    ["mid", t1, t2],
    ["dark", t2, Infinity],
  ];
  for (const [band, lo, hi] of bands) {
    let m: Uint8Array = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) m[i] = subj[i] && depth[i] >= lo && depth[i] < hi ? 1 : 0;
    m = morph(morph(m, w, h, Math.max(2, Math.round(3 * sc)), false), w, h, Math.max(2, Math.round(3 * sc)), true);
    m = fillHoles(morph(morph(m, w, h, Math.max(3, Math.round(6 * sc)), true), w, h, Math.max(3, Math.round(6 * sc)), false), w, h);
    const { labels, sizes } = label(m, w, h);
    const keep = new Set<number>();
    for (let l = 1; l < sizes.length; l++) {
      const frac = sizes[l] / (w * h);
      if (frac < o.minRegionFrac) continue; // speck
      if (frac > o.maxRegionFrac) continue; // the form itself
      keep.add(l);
    }
    for (const pts of traceOuter(labels, keep, w, h)) {
      for (const [[ax, ay], [bx, by]] of dashContour(pts, dash, gap)) stamp(rgba, w, h, ax, ay, bx, by, lineW, TONE_COLORS[band]);
      regions[band]++;
    }
  }
  // Rule 1, strictly: a dash's thickness and the contour smoothing can spill a few pixels past the subject's edge.
  // Clip anything farther than `slack` px from the subject so nothing can float on empty paper.
  const slack = Math.max(2, Math.round(3 * sc));
  const near = morph(subj, w, h, slack, true);
  let on = 0;
  for (let i = 0; i < w * h; i++) {
    if (rgba[i * 4 + 3] > 0 && !near[i]) rgba[i * 4 + 3] = 0;
    if (rgba[i * 4 + 3] > 0) on++;
  }
  return { rgba, width: w, height: h, regions, coveragePct: (on / (w * h)) * 100 };
}

/** The tones that actually got lines, in a stable order, for the on-screen key. */
export function tonesPresent(r: ToneBoundaryResult): ToneBand[] {
  return (["dark", "mid", "light"] as ToneBand[]).filter((b) => r.regions[b] > 0);
}
