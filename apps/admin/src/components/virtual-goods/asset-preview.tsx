/**
 * What an item looks like, from its own assets (`RPS-8`; P102d).
 *
 * The consumer shop's preview (P102c) is decoration beside a name; an operator
 * needs the values themselves, so each swatch carries its role and hex as
 * text. Parsed with the kind's `.strict()` schema, exactly as every client
 * draws it: assets that do not parse say so, because that item is drawn as the
 * default in the arena (`cosmeticsLookup`) and refused at the till. The colours
 * are catalogue data, so they are inline styles.
 */

import { VIRTUAL_GOOD_ASSET_SCHEMAS, type VirtualGood } from '@jeiger/contracts';

function Swatch({
  part,
  color,
}: {
  readonly part: string;
  readonly color: string;
}): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden
        className="inline-block size-4 rounded-sm border border-border"
        style={{ backgroundColor: color }}
      />
      <span className="font-mono text-xs">{`${part} ${color}`}</span>
    </span>
  );
}

export function AssetPreview({
  item,
}: {
  readonly item: Pick<VirtualGood, 'kind' | 'assets'>;
}): React.JSX.Element {
  const unreadable = (
    <span className="text-sm text-danger">assets unreadable — drawn as the default</span>
  );
  switch (item.kind) {
    case 'arena_theme': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.arena_theme.safeParse(item.assets);
      if (!assets.success) return unreadable;
      return (
        <span className="flex flex-wrap gap-2" data-testid="asset-preview">
          <Swatch part="floor" color={assets.data.floor} />
          <Swatch part="grid" color={assets.data.grid} />
          <Swatch part="accent" color={assets.data.accent} />
        </span>
      );
    }
    case 'skin': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.skin.safeParse(item.assets);
      if (!assets.success) return unreadable;
      return (
        <span data-testid="asset-preview">
          <Swatch part="glow" color={assets.data.glow} />
        </span>
      );
    }
    case 'animation': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.animation.safeParse(item.assets);
      if (!assets.success) return unreadable;
      return (
        <span className="font-mono text-xs" data-testid="asset-preview">
          {assets.data.animation}
        </span>
      );
    }
    case 'emote':
    case 'badge': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS[item.kind].safeParse(item.assets);
      if (!assets.success) return unreadable;
      return (
        <span className="text-lg" data-testid="asset-preview">
          {assets.data.glyph}
        </span>
      );
    }
  }
}
