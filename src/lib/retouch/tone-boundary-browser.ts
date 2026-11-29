/**
 * Retouch Studio: browser adapter for Contour Tone Boundary Mapping.
 *
 * Loads the source photo, resamples it to the stencil's pixel size (so the guide registers exactly with the
 * stencil), runs the pure algorithm in ./tone-boundary, and returns a transparent PNG blob URL for the overlay.
 * The stencil itself is never read or modified.
 */
import { computeToneBoundaries, tonesPresent, type ToneBand } from "./tone-boundary";

export interface ToneBoundaryLayer {
  /** Object URL of a transparent PNG the size of the stencil. Caller must revoke it. */
  url: string;
  width: number;
  height: number;
  /** Tones that actually received lines, for the on-screen key. */
  tones: ToneBand[];
}

/** The algorithm is O(pixels) with several passes. Cap its working size so a large phone photo stays responsive. */
export const TONE_BOUNDARY_MAX_EDGE = 1400;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read the photo."));
    img.src = src;
  });
}

/**
 * @param photoSrc   the original photo (data or object URL)
 * @param width      stencil width in px
 * @param height     stencil height in px
 */
export async function buildToneBoundaryLayer(photoSrc: string, width: number, height: number): Promise<ToneBoundaryLayer> {
  if (!photoSrc) throw new Error("There is no source photo for this stencil.");
  if (!(width > 0) || !(height > 0)) throw new Error("The stencil has no size yet.");
  const img = await loadImage(photoSrc);

  // Work at a bounded size, then scale the finished layer up to the stencil's size so registration is exact.
  const k = Math.min(1, TONE_BOUNDARY_MAX_EDGE / Math.max(width, height));
  const w = Math.max(8, Math.round(width * k));
  const h = Math.max(8, Math.round(height * k));

  // Fit the photo to the stencil's aspect the same way the stencil was made from it (stretch to the stencil box:
  // the stencil is generated at the photo's own aspect, so this is a plain resample, not a crop).
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This browser cannot process images here.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const grey = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) grey[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];

  const result = computeToneBoundaries(grey, w, h);

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const octx = out.getContext("2d");
  if (!octx) throw new Error("This browser cannot process images here.");
  octx.putImageData(new ImageData(new Uint8ClampedArray(result.rgba), w, h), 0, 0);

  // Upscale to the stencil's own size (smooth, so the dashes stay clean).
  const full = document.createElement("canvas");
  full.width = width;
  full.height = height;
  const fctx = full.getContext("2d");
  if (!fctx) throw new Error("This browser cannot process images here.");
  fctx.imageSmoothingQuality = "high";
  fctx.drawImage(out, 0, 0, width, height);

  const blob: Blob | null = await new Promise((res) => full.toBlob(res, "image/png"));
  if (!blob) throw new Error("Could not build the guide image.");
  return { url: URL.createObjectURL(blob), width, height, tones: tonesPresent(result) };
}
