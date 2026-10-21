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
 * - **Fill** — the translucent regolith (dark) / bone (light) tint over a
 *   25px saturating backdrop blur.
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
 * `glassSurface` is a panel, a bar, a sidebar, a toast; `Card variant="glass"`
 * adds its radius and shadow. `glassControl` is the plate a button, icon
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

export const glassSurface = `${PANEL} ${BLUR} inset-shadow-glass`;

/**
 * A panel **in the page's flow** — a dashboard's titled panel, one of a
 * column of them — is `glassSurface` without the backdrop filter (TASK-117u4).
 *
 * Nothing ever passes behind an in-flow panel but the canvas and its glows,
 * and those are wide radial gradients a 25px blur leaves as they are, so the
 * filter drew nothing a reader could see; what it cost was real. Every
 * `backdrop-filter` is a backdrop layer the engine composites on each frame,
 * off-screen ones included, and on a long dashboard (fourteen panels on a
 * business's analytics page) Linux WebKit stopped producing animation frames
 * at all: no frame in 20 seconds measured on Playwright's WebKit 1.64 in its
 * Linux image, frames every ~16 ms with the panels' filter off and the bars'
 * and buttons' kept (TASK-117u4). The fill, lens, rim, inner light
 * and outline are the same; a surface content scrolls under — a sticky bar,
 * a sidebar, a toast, a menu — keeps `glassSurface` and its blur.
 */
export const glassPane = `${PANEL} inset-shadow-glass`;

export const glassControl = `jg-glass jg-glass-control border ${LENS} bg-size-[100%_56%] ${BLUR} active:bg-(image:--gradient-glass-lens-press)`;

/** The rims a variant can pick, as the class that sets `--glass-rim`. */
export const glassRim = {
  brand: '[--glass-rim:var(--gradient-glass-rim-brand)]',
  uv: '[--glass-rim:var(--gradient-glass-rim-uv)]',
  danger: '[--glass-rim:var(--gradient-glass-rim-danger)]',
} as const;
