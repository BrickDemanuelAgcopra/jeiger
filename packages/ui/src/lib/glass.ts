/**
 * The one glass recipe (ADR-012 §6, "Glass v2" and "Liquid glass v3", owner
 * 2026-10-21: "Can you do liquid glass without distorting the text and make
 * them jibe with the overall theme?").
 *
 * Every glass surface in the product is built from these class lists, so a
 * change to the look is one edit here and one in the token source. Liquid
 * glass is made of **light, never lensing**: nothing here refracts or displaces
 * what is behind or inside the glass (no SVG displacement filter, no `filter`
 * on an element that holds text), so a label stays as crisp as on a solid
 * plate. The layers, bottom up:
 *
 * - **Fill** — the translucent regolith (dark) / bone (light) tint. Over a
 *   25px saturating backdrop blur only on chrome content passes under
 *   (`glassChrome`: a sticky bar, a sticky sidebar, a toast); in the page's
 *   flow there is no backdrop filter (`glassSurface`, `glassControl`,
 *   TASK-117u4).
 * - **Lens** — `--gradient-glass-lens`, a curved warm highlight across the top,
 *   drawn in a box that ends above any text: a panel's top `min(100%, 5rem)`,
 *   a control's top 56%, so it is gone by 28% of the height — where a label's
 *   glyphs start on the smallest button (a glass Badge narrows it to its top
 *   half, gone by 25%, where its glyphs start).
 * - **Inner light** — `inset-shadow-glass*`: a 1px top highlight under the rim,
 *   a soft shade along the bottom edge, a faint edge glow in the variant's
 *   colour. None reaches a label.
 * - **Specular rim** — `jg-glass` (the kit stylesheet): a 1px ring painted by
 *   `::before` just inside the outline, `--gradient-glass-rim` by default
 *   (warm light at the top-left, an ember glint at the bottom-right). A variant
 *   picks another rim by setting `--glass-rim` (`glassRim`). On a control the
 *   ring brightens on hover and on press, and the lens dims on press.
 * - **Outline** — the `glass-border` hairline under the ring, so a nested
 *   panel that drops the glass (and hides the ring) keeps its outline.
 *
 * `glassSurface` is a panel, a card, a notice in the flow; `glassChrome` a
 * sticky bar, a sticky sidebar, a toast. `Card variant="glass"` and
 * `variant="chrome"` add their radius and shadow. `glassControl` is the plate a button, icon
 * button or glass badge sits on, with the border **width** only: each variant
 * names its own fill, outline colour, rim and inner light.
 *
 * Plain strings in a module without `'use client'`, so a Server Component can
 * compose them (a helper exported from a client module is a client reference
 * on the server).
 */

const BLUR = 'backdrop-blur-glass backdrop-saturate-160';
const LENS = 'bg-(image:--gradient-glass-lens) bg-no-repeat';

const PANEL = `jg-glass border border-glass-border bg-glass ${LENS} bg-size-[100%_min(100%,--spacing(20))]`;

/**
 * The glass surface **in the page's flow** — a panel, a card, a notice, a
 * form's plate — with **no backdrop filter** (TASK-117u4).
 *
 * Nothing passes behind an in-flow surface but the fixed canvas and its glows,
 * wide radial gradients a 25px blur leaves as they are, so the filter drew
 * nothing a reader could see; what it cost was a backdrop layer the engine
 * re-renders under every repaint. On Playwright's WebKit 1.64 in its Linux
 * image a console page changing one label every 50 ms drew 35–55 frames in
 * 3 s with the in-flow filters and 127–138 without them, and CI's clicks,
 * which wait for two stable frames, timed out. The fill, lens, rim, inner
 * light and outline are the glass; the blur is {@link glassChrome}'s alone.
 */
export const glassSurface = `${PANEL} inset-shadow-glass`;

/**
 * The glass surface content passes **under** — a sticky or fixed top bar, a
 * sticky sidebar, a toast, a popover: `glassSurface` plus the saturating 25px
 * backdrop blur. Applied by name on those components only; nothing in the
 * page's flow takes it (TASK-117u4).
 */
export const glassChrome = `${glassSurface} ${BLUR}`;

/**
 * The plate a control stands on — a button, an icon button, a chip, a badge,
 * a segmented switcher, a console's current sidebar row. In the flow, so,
 * like `glassSurface`, without a backdrop filter (TASK-117u4); a control on a
 * blurred bar sits inside the bar's own backdrop root anyway.
 */
/**
 * A glass **panel** in the page's flow — `Card variant="glass"`, so the
 * consumer `glassPanel()`, business `glass()` and `Panel` — is `glassSurface`
 * with its inner light, drop shadow and specular rim pre-rendered:
 * `jg-glass-frame` (the kit stylesheet) draws `inset-shadow-glass`, `shadow-lg`
 * and the rim ring, baked once into a 9-slice image, as a `border-image`, with
 * the hairline as an outline.
 * Linux WebKit re-blurred every runtime box-shadow on each repaint of what is
 * under it, and a page of panels drew no frames at all (TASK-117u4); the
 * frame is a cached bitmap. The look is the same; `glassFrameOff` restores
 * the runtime stack for a box far from a panel's proportions.
 */
export const glassPanel = `${PANEL} jg-glass-frame`;

/**
 * The baked frame at the floating depth (`shadow-float` with the inner light),
 * for the page's one lifted panel — the event hero, the auth card
 * (TASK-117u4). Added beside `glassPanel`'s frame,
 * it wins (the kit stylesheet declares it second).
 */
export const glassFloat = 'jg-glass-frame-float';

/**
 * The baked frame for each proportion the frame images were rendered at
 * (TASK-117u4), so a box far from a panel's shape still draws its own glass
 * exactly: a section's tall sidebar, a sticky bar (56px, or 68px at the
 * floating depth), a one-line strip (a tab bar, a notice). Each replaces the
 * panel frame when added beside it.
 */
export const glassFrames = {
  panel: 'jg-glass-frame',
  float: 'jg-glass-frame-float',
  tall: 'jg-glass-frame-tall',
  bar: 'jg-glass-frame-bar',
  barFloat: 'jg-glass-frame-bar-float',
  strip: 'jg-glass-frame-strip',
} as const;

/**
 * Turns the baked frame off: the painted border, the runtime inner light and
 * the masked rim come back, for a box far from a panel's proportions (a
 * one-line strip, a tall sidebar) or one drawn inside another glass panel.
 */
export const glassFrameOff =
  '[border-image-source:none] outline-none inset-shadow-glass before:block';

export const glassControl = `jg-glass jg-glass-control border ${LENS} bg-size-[100%_56%] active:bg-(image:--gradient-glass-lens-press)`;

/**
 * The rims a variant can pick, as the class that sets `--glass-rim`, with the
 * tone's marker class (`jg-glass-brand` …): the accessibility fallbacks in the
 * kit stylesheet (TASK-117v — reduced transparency, more contrast, forced
 * colours) read it to give the control its solid colour instead of glass.
 */
export const glassRim = {
  brand: 'jg-glass-brand [--glass-rim:var(--gradient-glass-rim-brand)]',
  uv: 'jg-glass-uv [--glass-rim:var(--gradient-glass-rim-uv)]',
  danger: 'jg-glass-danger [--glass-rim:var(--gradient-glass-rim-danger)]',
} as const;
