/**
 * One catalogue item on the shop and inventory screens (P102c · `RPS-8`).
 *
 * The preview is drawn from the item's own assets, parsed with its kind's
 * `.strict()` schema: an arena is its floor, grid and accent; a skin its
 * glow; an emote or badge its glyph; an animation shows none. The colours are
 * the catalogue's **data** (PRD §12 q1023), so they come from the parsed
 * asset, never a literal; the swatch is hidden from a screen reader because
 * the item's name heads the card. Every action below it is the caller's, and
 * each names the item (WCAG: every card action labelled).
 */

import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { VIRTUAL_GOOD_ASSET_SCHEMAS, type VirtualGood } from '@jeiger/contracts';
import { Badge, Card, useTheme } from '@jeiger/ui-native';

import { RARITY_WORDS } from '@/lib/economy-copy';

type Swatch = readonly [name: 'floor' | 'grid' | 'accent' | 'glow', colour: string];

function previewOf(item: VirtualGood): { colours: Swatch[] } | { glyph: string } | null {
  switch (item.kind) {
    case 'arena_theme': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.arena_theme.safeParse(item.assets);
      return assets.success
        ? {
            colours: [
              ['floor', assets.data.floor],
              ['grid', assets.data.grid],
              ['accent', assets.data.accent],
            ],
          }
        : null;
    }
    case 'skin': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.skin.safeParse(item.assets);
      return assets.success ? { colours: [['glow', assets.data.glow]] } : null;
    }
    case 'emote':
    case 'badge': {
      const assets = VIRTUAL_GOOD_ASSET_SCHEMAS[item.kind].safeParse(item.assets);
      return assets.success ? { glyph: assets.data.glyph } : null;
    }
    default:
      return null;
  }
}

export function ItemCard({
  item,
  status,
  children,
  testID,
}: {
  readonly item: VirtualGood;
  /** "Equipped", "Owned", "300 coins"… already worded by the screen. */
  readonly status: string;
  readonly children?: ReactNode;
  readonly testID?: string;
}) {
  const theme = useTheme();
  const preview = previewOf(item);
  const swatch = theme.space[6];
  return (
    <Card variant="glass">
      <View style={{ gap: theme.space[2] }} testID={testID}>
        <View
          style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.space[3] }}
        >
          <View style={{ gap: theme.space[1], flexShrink: 1 }}>
            <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>{item.name}</Text>
            <Badge size="sm">{RARITY_WORDS[item.rarity]}</Badge>
          </View>
          {preview === null ? null : (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{ flexDirection: 'row', gap: theme.space[1] }}
            >
              {'glyph' in preview ? (
                <Text style={{ ...theme.type.h2, color: theme.colors.foreground }}>
                  {preview.glyph}
                </Text>
              ) : (
                // Keyed by role: an arena's floor and grid may be the same colour.
                preview.colours.map(([name, colour]) => (
                  <View
                    key={name}
                    style={{
                      width: swatch,
                      height: swatch,
                      borderRadius: theme.radius.sm,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: colour,
                    }}
                  />
                ))
              )}
            </View>
          )}
        </View>
        {item.description.length === 0 ? null : (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {item.description}
          </Text>
        )}
        <Text
          style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
          testID={testID === undefined ? undefined : `${testID}-status`}
        >
          {status}
        </Text>
        {children}
      </View>
    </Card>
  );
}
