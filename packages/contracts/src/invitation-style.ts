/**
 * The Invitation Style of a Meetup Event (TASK-172 · `EVT-15`; PRD §12 q1261,
 * q1272; PDD §8.13).
 *
 * "Theme" is taken — `EVT-5`'s Event Theme is the event's products — so the
 * owner's "Partiful-style theme" is called the **Invitation Style**: a poster,
 * a colour, a font and an effect.
 *
 * ## Colour
 *
 * Twelve preset colours, or a custom hue. Each gives a `background` and an
 * `accent`; the text colour is never chosen by a person — `foregroundFor`
 * computes black or white, whichever contrasts more with the background. The
 * larger of the two contrasts is at least ~4.58:1 for **any** colour (the
 * worst case is a background whose luminance sits where both are equal), so
 * every style meets WCAG 2.1 AA for body text (4.5:1) by construction, and a
 * unit test walks every preset and every hue to hold it.
 *
 * These catalogues are written into CHECK constraints (`${list(X)}`): change
 * one only with a migration (`check-catalogues.test.ts`).
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';

/* ------------------------------------------------------------------ colours */

export interface InvitationPalette {
  /** The page behind the poster and the title. */
  readonly background: string;
  /** Buttons, links and the effect's particles. */
  readonly accent: string;
}

/** Preset colours, `#rrggbb`. Order is the swatch order. */
export const INVITATION_PALETTE_COLOURS = {
  ember: { background: '#c2410c', accent: '#fed7aa' },
  sunset: { background: '#f97316', accent: '#7c2d12' },
  blush: { background: '#fbcfe8', accent: '#9d174d' },
  cherry: { background: '#9f1239', accent: '#fecdd3' },
  lilac: { background: '#c4b5fd', accent: '#4c1d95' },
  midnight: { background: '#1e1b4b', accent: '#a5b4fc' },
  ocean: { background: '#0e7490', accent: '#a5f3fc' },
  mint: { background: '#a7f3d0', accent: '#065f46' },
  forest: { background: '#14532d', accent: '#bbf7d0' },
  sand: { background: '#f5e6c8', accent: '#78350f' },
  gold: { background: '#facc15', accent: '#713f12' },
  slate: { background: '#334155', accent: '#e2e8f0' },
} as const satisfies Record<string, InvitationPalette>;

export const INVITATION_PALETTES = Object.keys(INVITATION_PALETTE_COLOURS) as [
  keyof typeof INVITATION_PALETTE_COLOURS,
  ...(keyof typeof INVITATION_PALETTE_COLOURS)[],
];
export const InvitationPaletteSchema = z.enum(INVITATION_PALETTES);
export type InvitationPaletteId = z.infer<typeof InvitationPaletteSchema>;

/** A custom hue, in degrees. */
export const InvitationHueSchema = z.int().min(0).max(359);

/** The two text colours a style may compute. */
/**
 * Pure black and white. Not a softer `#111111`: the "at least ~4.58:1 on any
 * colour" guarantee is a property of the two extremes, and with `#111111` the
 * worst background drops to ~4.35:1 — below AA (the unit test found it).
 */
export const INVITATION_FOREGROUNDS = { dark: '#000000', light: '#ffffff' } as const;

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.1 relative luminance of `#rrggbb`. */
export function relativeLuminance(colour: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(colour);
  if (match === null) throw new Error(`not a #rrggbb colour: ${colour}`);
  const [r, g, b] = [match[1], match[2], match[3]].map((part) =>
    channel(Number.parseInt(part ?? '0', 16)),
  );
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

/** WCAG 2.1 contrast ratio between two `#rrggbb` colours, 1–21. */
export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].toSorted((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/** Black or white, whichever contrasts more with `background` — never a person's choice. */
export function foregroundFor(background: string): string {
  const dark = contrastRatio(background, INVITATION_FOREGROUNDS.dark);
  const light = contrastRatio(background, INVITATION_FOREGROUNDS.light);
  return dark >= light ? INVITATION_FOREGROUNDS.dark : INVITATION_FOREGROUNDS.light;
}

function hex(value: number): string {
  return Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, '0');
}

/** `hsl(h, s%, l%)` as `#rrggbb`. */
export function hslToHex(hue: number, saturation: number, lightness: number): string {
  const s = saturation / 100;
  const l = lightness / 100;
  const k = (n: number): number => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${hex(f(0) * 255)}${hex(f(8) * 255)}${hex(f(4) * 255)}`;
}

/** A custom hue's colours: a strong background and a pale accent of the same hue. */
export function paletteForHue(hue: number): InvitationPalette {
  return { background: hslToHex(hue, 65, 42), accent: hslToHex(hue, 85, 88) };
}

/* -------------------------------------------------------- fonts and effects */

/** Self-hosted (`next/font/local`, OFL), so no request leaves for a font CDN. */
export const INVITATION_FONTS = ['classic', 'modern', 'friendly', 'script', 'typewriter'] as const;
export const InvitationFontSchema = z.enum(INVITATION_FONTS);
export type InvitationFont = z.infer<typeof InvitationFontSchema>;

/** CSS particles; `none` under reduced motion or reduced transparency, whatever was chosen. */
export const INVITATION_EFFECTS = ['none', 'confetti', 'sparkles', 'bubbles', 'snow'] as const;
export const InvitationEffectSchema = z.enum(INVITATION_EFFECTS);
export type InvitationEffect = z.infer<typeof InvitationEffectSchema>;

/* ------------------------------------------------------------ the library */

export const INVITATION_OCCASIONS = [
  'birthday',
  'dinner',
  'picnic',
  'game_night',
  'happy_hour',
  'product_launch',
] as const;
export const InvitationOccasionSchema = z.enum(INVITATION_OCCASIONS);
export type InvitationOccasion = z.infer<typeof InvitationOccasionSchema>;

export const INVITATION_MOODS = ['festive', 'cozy', 'elegant', 'playful', 'calm', 'bold'] as const;
export const InvitationMoodSchema = z.enum(INVITATION_MOODS);
export type InvitationMood = z.infer<typeof InvitationMoodSchema>;

/** The poster artworks shipped in `packages/ui` (original SVG, q1272). */
export const INVITATION_ART = [
  'balloons',
  'candles',
  'blanket',
  'dice',
  'glasses',
  'rocket',
] as const;
export const InvitationArtSchema = z.enum(INVITATION_ART);
export type InvitationArt = z.infer<typeof InvitationArtSchema>;

export const INVITATION_TEMPLATE_STATUSES = ['active', 'hidden'] as const;

export const InvitationTemplateSchema = z
  .object({
    id: IdSchema,
    occasion: InvitationOccasionSchema,
    moods: z.array(InvitationMoodSchema),
    art: InvitationArtSchema,
    palette: InvitationPaletteSchema,
    font: InvitationFontSchema,
    effect: InvitationEffectSchema,
  })
  .strict();
export type InvitationTemplate = z.infer<typeof InvitationTemplateSchema>;

export const InvitationTemplateListSchema = z
  .object({ items: z.array(InvitationTemplateSchema) })
  .strict();
export type InvitationTemplateList = z.infer<typeof InvitationTemplateListSchema>;

/* -------------------------------------------------------------- the style */

/**
 * What an editor saves. A colour is a preset **or** a custom hue, never both;
 * the poster is a template's artwork, an uploaded `poster` (by media id) or
 * nothing.
 */
export const InvitationStyleWriteSchema = z
  .object({
    templateId: IdSchema.nullable(),
    posterMediaId: IdSchema.nullable(),
    palette: InvitationPaletteSchema.nullable(),
    customHue: InvitationHueSchema.nullable(),
    font: InvitationFontSchema,
    effect: InvitationEffectSchema,
  })
  .strict()
  .refine((style) => (style.palette === null) !== (style.customHue === null), {
    message: 'Choose a colour or a custom hue.',
    path: ['palette'],
  });
export type InvitationStyleWrite = z.infer<typeof InvitationStyleWriteSchema>;

/** The poster as the surfaces draw it. */
export const InvitationPosterSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('art'), art: InvitationArtSchema }).strict(),
  z
    .object({
      kind: z.literal('media'),
      mediaId: IdSchema,
      /** The square still (the first frame). */
      url: z.string().min(1),
      /** Present when the upload was animated. */
      animatedUrl: z.string().min(1).nullable(),
    })
    .strict(),
  z.object({ kind: z.literal('none') }).strict(),
]);
export type InvitationPoster = z.infer<typeof InvitationPosterSchema>;

const HexSchema = z.string().regex(/^#[0-9a-f]{6}$/u);

/** The style as every surface draws it: the colours resolved, the text colour computed. */
export const InvitationStyleViewSchema = z
  .object({
    templateId: IdSchema.nullable(),
    palette: InvitationPaletteSchema.nullable(),
    customHue: InvitationHueSchema.nullable(),
    poster: InvitationPosterSchema,
    background: HexSchema,
    accent: HexSchema,
    foreground: HexSchema,
    font: InvitationFontSchema,
    effect: InvitationEffectSchema,
  })
  .strict();
export type InvitationStyleView = z.infer<typeof InvitationStyleViewSchema>;

/**
 * `open` is the flag (`invitation_style`) on a Meetup; `style` is null until
 * an editor saves one; `custom` says whether a custom poster or hue is
 * allowed for this caller (`event.invitation_style.custom`).
 */
export const EventInvitationStyleSchema = z
  .object({
    open: z.boolean(),
    custom: z.boolean(),
    style: InvitationStyleViewSchema.nullable(),
  })
  .strict();
export type EventInvitationStyle = z.infer<typeof EventInvitationStyleSchema>;

/** The colours a saved choice draws with. */
export function resolveColours(choice: {
  readonly palette: InvitationPaletteId | null;
  readonly customHue: number | null;
}): { background: string; accent: string; foreground: string } {
  const base =
    choice.palette === null
      ? paletteForHue(choice.customHue ?? 0)
      : INVITATION_PALETTE_COLOURS[choice.palette];
  return {
    background: base.background,
    accent: base.accent,
    foreground: foregroundFor(base.background),
  };
}
