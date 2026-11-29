import { expect, test } from "bun:test";
import { computeToneBoundaries, shadeDepth, subjectMask, tonesPresent, TONE_COLORS, type ToneBand } from "./tone-boundary";

const W = 240;
const H = 300;

/** White paper with a lit subject (grey 205) in the middle and optional shaded blocks of the given grey. */
function scene(blocks: Array<{ x: number; y: number; w: number; h: number; grey: number }>, subjectGrey = 205) {
  const g = new Float32Array(W * H).fill(255);
  for (let y = 30; y < 270; y++) for (let x = 30; x < 210; x++) g[y * W + x] = subjectGrey;
  for (const b of blocks) for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) g[y * W + x] = b.grey;
  return g;
}

function colourOf(rgba: Uint8ClampedArray, band: ToneBand): number {
  const [r, g, b] = TONE_COLORS[band];
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 3] > 128 && Math.abs(rgba[i] - r) < 8 && Math.abs(rgba[i + 1] - g) < 8 && Math.abs(rgba[i + 2] - b) < 8) n++;
  return n;
}

test("RULE 2: a plain lit subject with no shading gets no lines at all", () => {
  const r = computeToneBoundaries(scene([]), W, H);
  expect(r.regions).toEqual({ dark: 0, mid: 0, light: 0 });
  expect(r.coveragePct).toBe(0);
  expect(tonesPresent(r)).toEqual([]);
});

test("a dark shadow gets a RED broken line, and only red", () => {
  const r = computeToneBoundaries(scene([{ x: 80, y: 110, w: 70, h: 70, grey: 50 }]), W, H);
  expect(r.regions.dark).toBe(1);
  expect(r.regions.mid).toBe(0);
  expect(r.regions.light).toBe(0);
  expect(colourOf(r.rgba, "dark")).toBeGreaterThan(100);
  expect(colourOf(r.rgba, "mid")).toBe(0);
  expect(colourOf(r.rgba, "light")).toBe(0);
});

test("a mid shadow gets ORANGE and a light shadow gets YELLOW", () => {
  const mid = computeToneBoundaries(scene([{ x: 80, y: 110, w: 70, h: 70, grey: 125 }]), W, H); // depth ~80
  expect(mid.regions.mid).toBe(1);
  expect(colourOf(mid.rgba, "mid")).toBeGreaterThan(100);
  const light = computeToneBoundaries(scene([{ x: 80, y: 110, w: 70, h: 70, grey: 160 }]), W, H); // depth ~45
  expect(light.regions.light).toBe(1);
  expect(colourOf(light.rgba, "light")).toBeGreaterThan(100);
});

test("RULE 2: only the tones that exist are drawn, nothing forced", () => {
  const r = computeToneBoundaries(
    scene([
      { x: 50, y: 60, w: 50, h: 50, grey: 50 }, // dark
      { x: 130, y: 190, w: 50, h: 50, grey: 160 }, // light
    ]),
    W,
    H,
  );
  expect(tonesPresent(r)).toEqual(["dark", "light"]);
  expect(colourOf(r.rgba, "mid")).toBe(0);
});

test("RULE 1: nothing is ever drawn far out on the white paper", () => {
  const r = computeToneBoundaries(scene([{ x: 40, y: 40, w: 60, h: 60, grey: 50 }]), W, H); // shadow right at the subject's corner
  let stray = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const outsideBy = Math.max(30 - x, x - 209, 30 - y, y - 269, 0);
      if (outsideBy > 8 && r.rgba[(y * W + x) * 4 + 3] > 0) stray++;
    }
  expect(stray).toBe(0);
});

test("RULE 3: a shaded region that is most of the picture is the form itself and is not circled", () => {
  const r = computeToneBoundaries(scene([{ x: 30, y: 30, w: 180, h: 240, grey: 50 }], 205), W, H);
  expect(r.regions.dark).toBe(0);
});

test("RULE 4: specks are ignored", () => {
  const r = computeToneBoundaries(scene([{ x: 100, y: 140, w: 5, h: 5, grey: 40 }]), W, H);
  expect(r.regions).toEqual({ dark: 0, mid: 0, light: 0 });
});

test("the guide is broken, not a solid line: repeating dashes with gaps between them", () => {
  const r = computeToneBoundaries(scene([{ x: 70, y: 100, w: 100, h: 100, grey: 50 }]), W, H);
  expect(r.regions.dark).toBe(1);
  // Walk along the shadow's top edge (rows 99..102 together, since the line is a couple of pixels thick).
  const on: boolean[] = [];
  for (let x = 85; x <= 155; x++) {
    let hit = false;
    for (let y = 99; y <= 102; y++) if (r.rgba[(y * W + x) * 4 + 3] > 0) hit = true;
    on.push(hit);
  }
  const dashes = on.reduce((n, v, i) => n + (v && !on[i - 1] ? 1 : 0), 0);
  const gaps = on.filter((v) => !v).length;
  expect(dashes).toBeGreaterThanOrEqual(4); // several dashes along ~70px, so it repeats
  expect(gaps).toBeGreaterThanOrEqual(10); // and real gaps separate them
  expect(on.filter(Boolean).length).toBeGreaterThan(on.length / 3); // but it is mostly line, not mostly gap
});

test("a uniformly dark subject (e.g. dark hair) is not 'shaded': depth stays ~0", () => {
  const g = new Float32Array(W * H).fill(255);
  for (let y = 30; y < 270; y++) for (let x = 30; x < 210; x++) g[y * W + x] = 60;
  const subj = subjectMask(g, W, H, 238);
  const d = shadeDepth(g, subj, W, H);
  let mx = 0;
  for (const v of d) mx = Math.max(mx, v);
  expect(mx).toBeLessThan(2);
});

test("a wide shadow is detected across its whole width, not just its rim", () => {
  const g = scene([{ x: 70, y: 100, w: 100, h: 100, grey: 60 }]);
  const subj = subjectMask(g, W, H, 238);
  const d = shadeDepth(g, subj, W, H);
  expect(d[150 * W + 120]).toBeGreaterThan(100); // dead centre of the shadow
  expect(d[60 * W + 60]).toBeLessThan(5); // lit area elsewhere
});

test("the backdrop is separated from the subject; interior white (an eye highlight) stays part of the subject", () => {
  const g = scene([{ x: 100, y: 130, w: 14, h: 14, grey: 255 }]); // a white spot fully inside the subject
  const subj = subjectMask(g, W, H, 238);
  expect(subj[10 * W + 10]).toBe(0); // paper
  expect(subj[137 * W + 107]).toBe(1); // interior highlight is subject, not backdrop
  expect(subj[150 * W + 120]).toBe(1);
});

test("the stencil is never touched: the result is a separate transparent layer of the requested size", () => {
  const r = computeToneBoundaries(scene([{ x: 80, y: 110, w: 70, h: 70, grey: 50 }]), W, H);
  expect(r.rgba.length).toBe(W * H * 4);
  expect(r.width).toBe(W);
  expect(r.height).toBe(H);
  let transparent = 0;
  for (let i = 3; i < r.rgba.length; i += 4) if (r.rgba[i] === 0) transparent++;
  expect(transparent / (W * H)).toBeGreaterThan(0.9); // almost everything is see-through
});

test("it is deterministic: the same photo always gives the same guide", () => {
  const s = scene([{ x: 80, y: 110, w: 70, h: 70, grey: 50 }]);
  const a = computeToneBoundaries(s, W, H);
  const b = computeToneBoundaries(s, W, H);
  expect(Buffer.from(a.rgba).equals(Buffer.from(b.rgba))).toBe(true);
});
