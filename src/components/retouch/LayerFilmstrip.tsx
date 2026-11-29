/**
 * Retouch Studio — LayerFilmstrip (Tattoo Mode).
 *
 * Horizontal scroll row of small square layer thumbnails, bottom -> top, with
 * the stencil last. Presentational only: it renders a TattooStack
 * (src/lib/retouch/layer-state.ts) and reports intent through callbacks; it
 * owns no state and never mutates the stack.
 *
 * Visual language is ToolRow's: dark glass pill (bg-black/75 + backdrop-blur),
 * active item marked with bg-gradient-primary (ToolRow's own active fill),
 * lucide icons at size 17 on the icon buttons. Thumbnails are 36px against
 * ToolRow's ~44px buttons (about 18% smaller) so the strip reads as secondary
 * to the main dock.
 *
 * The stencil layer has no `src` (its pixels live in RetouchCanvas), so its
 * thumbnail comes from the `stencilThumb` prop.
 */
import { Eye, EyeOff, Loader2, Lock, Plus } from "lucide-react";
import type { TattooLayer, TattooStack } from "@/lib/retouch/layer-state";
import { MAX_LAYERS } from "@/lib/retouch/layer-state";
import { TONE_COLORS, TONE_LABELS, type ToneBand } from "@/lib/retouch/tone-boundary";

export interface LayerFilmstripProps {
  stack: TattooStack;
  /** Data/object URL of the current stencil, for the stencil layer's thumbnail. */
  stencilThumb: string | null;
  onSelect: (id: string) => void;
  onToggleVisible: (id: string) => void;
  onAdd: () => void;
  /**
   * Contour Tone Boundary Mapping. All optional, so a caller that does not offer the option renders exactly as before.
   * `toneGuide` is "off", "building" while the guide is computed, or "on" with the tones that actually got lines.
   */
  toneGuide?: { state: "off" | "building" | "on"; tones: ToneBand[]; error: string | null; available: boolean };
  onToggleToneGuide?: () => void;
}

const KIND_LABEL: Record<TattooLayer["kind"], string> = {
  stencil: "Stencil",
  reference: "Reference",
  guide: "Guide",
};

export function LayerFilmstrip({ stack, stencilThumb, onSelect, onToggleVisible, onAdd, toneGuide, onToggleToneGuide }: LayerFilmstripProps) {
  const full = stack.layers.length >= MAX_LAYERS;
  return (
    <div className="absolute left-1/2 -translate-x-1/2 bottom-[132px] w-[min(480px,94vw)] rounded-2xl bg-black/75 backdrop-blur px-2 py-2">
      <div className="flex items-end gap-2 overflow-x-auto" role="listbox" aria-label="Layers">
        {stack.layers.map((layer) => {
          const active = layer.id === stack.activeId;
          const thumb = layer.kind === "stencil" ? stencilThumb : layer.src;
          return (
            <div key={layer.id} className="flex flex-col items-center gap-0.5 shrink-0">
              <button
                role="option"
                aria-selected={active}
                aria-label={`${layer.name} (${KIND_LABEL[layer.kind]})`}
                onClick={() => onSelect(layer.id)}
                className={`relative rounded-xl p-[2px] transition ${
                  active ? "bg-gradient-primary" : "bg-white/10 hover:bg-white/25"
                }`}
              >
                <span
                  className="block h-9 w-9 rounded-[10px] bg-white bg-cover bg-center overflow-hidden"
                  style={thumb ? { backgroundImage: `url(${thumb})`, backgroundSize: "contain", backgroundRepeat: "no-repeat" } : undefined}
                >
                  {!layer.visible ? <span className="block h-full w-full bg-black/55" /> : null}
                </span>
                {layer.locked ? (
                  <Lock size={9} className="absolute bottom-0.5 right-0.5 text-white drop-shadow" aria-label="Locked" />
                ) : null}
              </button>
              <span
                className={`max-w-[44px] truncate text-[9px] font-semibold ${active ? "text-white" : "text-white/60"}`}
              >
                {layer.name}
              </span>
              <button
                onClick={() => onToggleVisible(layer.id)}
                className="text-white/60 hover:text-white"
                aria-label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
              >
                {layer.visible ? <Eye size={12} /> : <EyeOff size={12} />}
              </button>
            </div>
          );
        })}
        <div className="flex flex-col items-center gap-0.5 shrink-0">
          <button
            onClick={onAdd}
            disabled={full}
            aria-label={full ? `Layer limit reached (${MAX_LAYERS})` : "Add reference layer"}
            className="h-10 w-10 grid place-items-center rounded-xl border border-dashed border-white/30 text-white/70 hover:text-white disabled:opacity-30"
          >
            <Plus size={17} />
          </button>
        </div>
      </div>
      {toneGuide && onToggleToneGuide ? (
        <div className="mt-2 border-t border-white/10 pt-2">
          <button
            type="button"
            role="switch"
            aria-checked={toneGuide.state === "on"}
            aria-label="Contour tone boundary mapping"
            disabled={!toneGuide.available || toneGuide.state === "building"}
            onClick={onToggleToneGuide}
            className="flex w-full items-center justify-between gap-3 rounded-xl px-2 py-1.5 text-left text-white/90 hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <span className="min-w-0">
              <span className="block text-xs font-semibold">Contour tone boundary mapping</span>
              <span className="block text-[10px] leading-snug text-white/60">
                {toneGuide.available
                  ? "Broken lines around the shaded areas of your photo. Your stencil is not changed."
                  : "Needs the original photo. Open a stencil you just generated."}
              </span>
            </span>
            {toneGuide.state === "building" ? (
              <Loader2 size={16} className="shrink-0 animate-spin text-white/70" />
            ) : (
              <span
                aria-hidden
                className={`relative h-5 w-9 shrink-0 rounded-full transition ${toneGuide.state === "on" ? "bg-gradient-primary" : "bg-white/20"}`}
              >
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${toneGuide.state === "on" ? "left-[18px]" : "left-0.5"}`} />
              </span>
            )}
          </button>
          {toneGuide.error ? <p className="px-2 pt-1 text-[10px] text-red-300">{toneGuide.error}</p> : null}
          {toneGuide.state === "on" ? (
            toneGuide.tones.length ? (
              <ul className="flex flex-wrap gap-x-3 gap-y-1 px-2 pt-1.5" aria-label="Guide key">
                {toneGuide.tones.map((t) => (
                  <li key={t} className="flex items-center gap-1.5 text-[10px] text-white/80">
                    <span
                      aria-hidden
                      className="inline-block h-0 w-4 border-t-2 border-dashed"
                      style={{ borderColor: `rgb(${TONE_COLORS[t].join(",")})` }}
                    />
                    {TONE_LABELS[t]}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-2 pt-1 text-[10px] text-white/60">No distinct shaded areas found in this photo, so no lines were drawn.</p>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default LayerFilmstrip;
