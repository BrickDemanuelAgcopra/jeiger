/**
 * The CMS bands above the masonry (TASK-094h · feature map §6 "CMS hero &
 * sections", §35 row 1; the web's `FeedSections`, P90b).
 *
 * The bands ride `GET /feed/masonry` (`MasonryPage.sections`); `cmsBandLayout`
 * (contracts) maps §35's fifteen kinds onto six layouts, and nothing here
 * fetches anything about a featured business — every item is what the editor
 * wrote (q729). Only position-0 bands are drawn, above the grid: the infinite
 * masonry has no slot for a band after card _n_ on either surface (q735).
 *
 * A band's `href` and each item's are paths; one that is not is drawn as text
 * rather than followed (`openCmsLink` → `isSafeCmsPath`). Images arrive as
 * URLs the provider already resolved (approved only).
 */

import { Pressable, ScrollView, Text, View } from 'react-native';
import { Image } from 'expo-image';
import {
  cmsBandLayout,
  isSafeCmsPath,
  keyedByContent,
  type FeedSection,
  type FeedSectionItem,
} from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { openCmsLink } from '@/lib/cms-links';

/** The bands scheduled at `position` (0 = above the grid), in the order the API sent them. */
export function FeedBands({
  sections,
  position = 0,
}: {
  readonly sections: readonly FeedSection[];
  readonly position?: number;
}) {
  const theme = useTheme();
  const here = sections.filter((section) => section.afterPosition === position);
  if (here.length === 0) return null;
  return (
    <View style={{ gap: theme.space[4], paddingBottom: theme.space[4] }} testID="feed-bands">
      {here.map((section) => (
        <Band key={section.key} section={section} />
      ))}
    </View>
  );
}

function Band({ section }: { readonly section: FeedSection }) {
  const theme = useTheme();
  const layout = cmsBandLayout(section.kind);
  const linked = isSafeCmsPath(section.href);

  const title = (
    <Text
      accessibilityRole="header"
      style={{
        ...(layout === 'hero' ? theme.type.h2 : theme.type.h3),
        color: theme.colors.foreground,
        ...(linked ? { textDecorationLine: 'underline' as const } : {}),
      }}
    >
      {section.title}
    </Text>
  );

  const boxed = layout === 'hero' || layout === 'section';
  return (
    <View
      style={{
        gap: theme.space[2],
        ...(boxed
          ? {
              padding: theme.space[4],
              borderRadius: theme.radius.card,
              // Card-glass colours (TASK-117u4).
              borderWidth: 1,
              borderColor: theme.colors.borderStrong,
              backgroundColor: theme.colors.glass,
            }
          : {}),
      }}
      testID={`feed-band-${section.key}`}
    >
      {layout === 'banner' ? <BandImage url={section.imageUrl} tall /> : null}
      {linked ? (
        <Pressable
          accessibilityRole="link"
          onPress={() => openCmsLink(section.href)}
          style={{ alignSelf: 'flex-start' }}
        >
          {title}
        </Pressable>
      ) : (
        title
      )}
      {section.subtitle === null ? null : (
        <Text
          style={{
            ...(layout === 'hero' ? theme.type.body : theme.type.bodySm),
            color: theme.colors.foregroundMuted,
          }}
        >
          {section.subtitle}
        </Text>
      )}
      {boxed ? <BandImage url={section.imageUrl} /> : null}
      {layout === 'cards' ? <BandCards items={section.items} /> : null}
      {layout === 'quotes' ? <BandQuotes items={section.items} /> : null}
    </View>
  );
}

function BandImage({
  url,
  tall = false,
}: {
  readonly url: string | null;
  readonly tall?: boolean;
}) {
  const theme = useTheme();
  if (url === null) return null;
  return (
    <Image
      source={{ uri: url }}
      accessible={false}
      style={{ width: '100%', height: tall ? 180 : 140, borderRadius: theme.radius.input }}
      contentFit="cover"
    />
  );
}

/** A horizontal row of editor-written cards: an image, a title, a line, a link. */
function BandCards({ items }: { readonly items: readonly FeedSectionItem[] }) {
  const theme = useTheme();
  if (items.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: theme.space[3] }}
    >
      {keyedByContent(items, itemText).map(({ key, value: item }) => {
        const body = (
          <View style={{ width: 160, gap: theme.space[1] }}>
            {item.imageUrl === null ? null : (
              <Image
                source={{ uri: item.imageUrl }}
                accessible={false}
                style={{ width: 160, height: 120, borderRadius: theme.radius.input }}
                contentFit="cover"
              />
            )}
            <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
              {item.title}
            </Text>
            {item.subtitle === null ? null : (
              <Text
                numberOfLines={2}
                style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
              >
                {item.subtitle}
              </Text>
            )}
          </View>
        );
        return isSafeCmsPath(item.href) ? (
          <Pressable
            key={key}
            accessibilityRole="link"
            accessibilityLabel={item.title}
            onPress={() => openCmsLink(item.href)}
          >
            {body}
          </Pressable>
        ) : (
          <View key={key}>{body}</View>
        );
      })}
    </ScrollView>
  );
}

/** Testimonials: each item's title is the quotation and its subtitle who said it. */
function BandQuotes({ items }: { readonly items: readonly FeedSectionItem[] }) {
  const theme = useTheme();
  if (items.length === 0) return null;
  return (
    <View style={{ gap: theme.space[3] }}>
      {keyedByContent(items, itemText).map(({ key, value: item }) => (
        <View
          key={key}
          style={{
            gap: theme.space[1],
            padding: theme.space[3],
            borderRadius: theme.radius.input,
            borderWidth: 1,
            borderColor: theme.colors.border,
          }}
        >
          <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>{item.title}</Text>
          {item.subtitle === null ? null : (
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {item.subtitle}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

/** An item's key text: items carry no id, and a band is only ever re-rendered whole. */
function itemText(item: FeedSectionItem): string {
  return `${item.title}|${item.href ?? ''}`;
}
