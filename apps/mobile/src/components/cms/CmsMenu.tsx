/**
 * The `mobile` navigation menu, as this viewer sees it (TASK-094h · `CMS-1`;
 * feature map §35 row 5; the web's `CmsHeaderNav`, P90b; ADR-116 §3, q733).
 *
 * Which items are here was decided by the API — `cmsVisibleTo` over the
 * session, the plan, the country, the flags and the platform this phone named
 * — so this component draws what it was given and decides nothing. There is no
 * "Pro menu" and no plan name anywhere in this app: a Pro link is an item
 * whose rule names a plan id.
 *
 * The phone's tabs and the Profile list are its built-in navigation, so a menu
 * never published (or unreadable) draws nothing at all rather than a fallback.
 * One level of nesting: a parent's children are drawn under it, indented, and
 * the parent stays a link of its own.
 *
 * `icon` is a name each client maps onto its own set; one this app's set does
 * not have draws no icon — the label carries the item either way.
 */

import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type { CmsNavNode } from '@jeiger/contracts';
import { GlassSurface, Icon, ICON_NAMES, type IconName, useTheme } from '@jeiger/ui-native';

import { navigationMenu } from '@/lib/api/cms';
import { CMS_COPY } from '@/lib/cms-copy';
import { cmsLinkTarget, openCmsLink } from '@/lib/cms-links';

/** A CMS icon name this app can draw, or `null`. */
export function menuIconOf(name: string | null): IconName | null {
  return name !== null && (ICON_NAMES as readonly string[]).includes(name)
    ? (name as IconName)
    : null;
}

export function CmsMenu() {
  const theme = useTheme();
  const [items, setItems] = useState<readonly CmsNavNode[]>([]);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void (async () => {
        const next = await navigationMenu('mobile');
        if (live) setItems(next);
      })();
      return () => {
        live = false;
      };
    }, []),
  );

  if (items.length === 0) return null;
  return (
    <GlassSurface padding={theme.space[2]} style={{ gap: theme.space[1] }} testID="cms-menu">
      <Text
        accessibilityRole="header"
        style={{
          ...theme.type.label,
          color: theme.colors.foregroundMuted,
          paddingHorizontal: theme.space[3],
        }}
      >
        {CMS_COPY.menuHeading}
      </Text>
      {items.map((item) => (
        <View key={item.id}>
          <MenuRow node={item} depth={0} />
          {item.children.map((child) => (
            <MenuRow key={child.id} node={child} depth={1} />
          ))}
        </View>
      ))}
    </GlassSurface>
  );
}

function MenuRow({
  node,
  depth,
}: {
  readonly node: Pick<CmsNavNode, 'id' | 'label' | 'href' | 'icon'>;
  readonly depth: 0 | 1;
}) {
  const theme = useTheme();
  const target = cmsLinkTarget(node.href);
  const icon = menuIconOf(node.icon);
  const label = (
    <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
      {node.label}
    </Text>
  );
  const rowStyle = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.space[3],
    minHeight: theme.control.md,
    paddingHorizontal: theme.space[3],
    paddingLeft: theme.space[3] + (depth === 1 ? theme.space[6] : 0),
  };

  // A link the schema should never have let through is shown, not followed.
  if (target === null) {
    return (
      <View style={rowStyle} testID={`cms-menu-${node.id}`}>
        {label}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={node.label}
      accessibilityHint={target.kind === 'external' ? CMS_COPY.opensInBrowser : undefined}
      onPress={() => openCmsLink(node.href)}
      style={({ pressed }) => ({
        ...rowStyle,
        borderRadius: theme.radius.input,
        backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
      })}
      testID={`cms-menu-${node.id}`}
    >
      {icon === null ? null : <Icon name={icon} size={18} color={theme.colors.foregroundMuted} />}
      {label}
      <Icon
        name={target.kind === 'external' ? 'external-link' : 'chevron-right'}
        size={18}
        color={theme.colors.foregroundSubtle}
      />
    </Pressable>
  );
}
