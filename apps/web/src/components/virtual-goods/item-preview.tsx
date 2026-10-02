/**
 * What a catalogue item looks like before it is bought (P102c · `RPS-8`).
 *
 * Drawn from the item's own assets, parsed with its kind's `.strict()` schema
 * (`VIRTUAL_GOOD_ASSET_SCHEMAS`): an arena is its floor, grid and accent; a
 * skin is its glow; an emote or a badge is its glyph; an animation is its
 * name. An item whose assets do not parse shows no preview rather than a
 * guess. The colours are the catalogue's data, so they are inline styles —
 * the design system's tokens are for the page around them. Decoration: the
 * item's name is the card's heading, so the swatch is hidden from a reader.
 */

import { VIRTUAL_GOOD_ASSET_SCHEMAS, type VirtualGood } from '@jeiger/contracts';

/** Keyed by role: an arena's floor and grid may be the same colour. */
function swatch([name, color]: readonly [string, string]): React.JSX.Element {
  return (
    <span
      key={name}
      className="size-6 rounded-sm border border-border"
      style={{ backgroundColor: color }}
    />
  );
}

export function ItemPreview({ item }: { readonly item: VirtualGood }): React.JSX.Element | null {
  switch (item.kind) {
    case 'arena_theme': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.arena_theme.safeParse(item.assets);
      if (!assets.success) return null;
      return (
        <span aria-hidden className="flex gap-1" data-testid="item-preview">
          {(
            [
              ['floor', assets.data.floor],
              ['grid', assets.data.grid],
              ['accent', assets.data.accent],
            ] as const
          ).map(swatch)}
        </span>
      );
    }
    case 'skin': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.skin.safeParse(item.assets);
      if (!assets.success) return null;
      return (
        <span aria-hidden className="flex gap-1" data-testid="item-preview">
          {swatch(['glow', assets.data.glow])}
        </span>
      );
    }
    case 'emote':
    case 'badge': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS[item.kind].safeParse(item.assets);
      if (!assets.success) return null;
      return (
        <span aria-hidden className="text-2xl leading-none" data-testid="item-preview">
          {assets.data.glyph}
        </span>
      );
    }
    default:
      return null;
  }
}
