/**
 * A CMS body, block by block (TASK-094h · `CMS-1`; the web's `CmsBlocks`,
 * P90b; ADR-116 §2).
 *
 * Every block is text drawn through `<Text>`, so nothing an editor typed is
 * ever interpreted — the model has no HTML field to interpret. A heading is a
 * `header` for a screen reader (a page's own title is the screen's header, so a
 * block heading is one level under it whatever its number), a link and a CTA
 * follow `openCmsLink`'s two cases, and an FAQ is a disclosure that says
 * whether it is open.
 *
 * Images are `cms` media ids resolved on mount (`cmsImage`); one the Private
 * Detector covered, or that cannot be read, is dropped and leaves its caption.
 */

import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { keyedByContent, type CmsBlock } from '@jeiger/contracts';
import { Button, Icon, useTheme } from '@jeiger/ui-native';

import { cmsImage, type CmsImage } from '@/lib/api/cms';
import { CMS_COPY } from '@/lib/cms-copy';
import { cmsLinkTarget, openCmsLink } from '@/lib/cms-links';

export function CmsBlocks({
  blocks,
  testID,
}: {
  readonly blocks: readonly CmsBlock[];
  readonly testID?: string;
}) {
  const theme = useTheme();
  const imageIds = blocks.flatMap((block) => (block.type === 'image' ? [block.mediaId] : []));
  const idsKey = imageIds.join(',');
  // Tagged with the ids it answers for (P88g's rule), so a new body never
  // draws the previous body's pictures.
  const [images, setImages] = useState<{
    key: string;
    byId: ReadonlyMap<string, CmsImage | null>;
  } | null>(null);

  useEffect(() => {
    if (idsKey.length === 0) return undefined;
    let live = true;
    const ids = idsKey.split(',');
    void (async () => {
      const pairs = await Promise.all(ids.map(async (id) => [id, await cmsImage(id)] as const));
      if (live) setImages({ key: idsKey, byId: new Map(pairs) });
    })();
    return () => {
      live = false;
    };
  }, [idsKey]);

  const resolved = images?.key === idsKey ? images.byId : new Map<string, CmsImage | null>();

  return (
    <View style={{ gap: theme.space[4] }} testID={testID}>
      {keyedByContent(blocks, (block) => JSON.stringify(block)).map(({ key, value: block }) => (
        <Block
          key={key}
          block={block}
          image={block.type === 'image' ? resolved.get(block.mediaId) : undefined}
        />
      ))}
    </View>
  );
}

function Block({
  block,
  image,
}: {
  readonly block: CmsBlock;
  /** `undefined` while it loads (or for a non-image), `null` when it is dropped. */
  readonly image: CmsImage | null | undefined;
}) {
  const theme = useTheme();
  const body = { ...theme.type.body, color: theme.colors.foreground };

  switch (block.type) {
    case 'heading':
      return (
        <Text
          accessibilityRole="header"
          style={{
            ...(block.level === 2 ? theme.type.h3 : theme.type.title),
            color: theme.colors.foreground,
          }}
        >
          {block.text}
        </Text>
      );
    case 'paragraph':
      return <Text style={body}>{block.text}</Text>;
    case 'list':
      return (
        <View style={{ gap: theme.space[1] }}>
          {keyedByContent(block.items, (item) => item).map(({ key, value }, index) => (
            <View key={key} style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Text style={body} accessibilityElementsHidden importantForAccessibility="no">
                {block.ordered ? `${String(index + 1)}.` : '•'}
              </Text>
              <Text style={{ ...body, flex: 1 }}>{value}</Text>
            </View>
          ))}
        </View>
      );
    case 'link':
      return <InlineLink href={block.href} label={block.label} />;
    case 'cta':
      return cmsLinkTarget(block.href) === null ? (
        <Text style={body}>{block.label}</Text>
      ) : (
        <Button onPress={() => openCmsLink(block.href)} style={{ alignSelf: 'flex-start' }}>
          {block.label}
        </Button>
      );
    case 'faq':
      return <Faq question={block.question} answer={block.answer} />;
    case 'image': {
      const caption =
        block.caption === null ? null : (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {block.caption}
          </Text>
        );
      if (image === undefined || image === null) return caption;
      return (
        <View style={{ gap: theme.space[2] }}>
          <Image
            source={{ uri: image.url }}
            accessible={block.alt.length > 0}
            accessibilityLabel={block.alt.length > 0 ? block.alt : undefined}
            style={{
              width: '100%',
              aspectRatio: image.width / image.height,
              borderRadius: theme.radius.input,
            }}
            contentFit="cover"
          />
          {caption}
        </View>
      );
    }
  }
}

/** A link inside a body: text-styled, with "opens in your browser" for an `https:` one. */
export function InlineLink({ href, label }: { readonly href: string; readonly label: string }) {
  const theme = useTheme();
  const target = cmsLinkTarget(href);
  const style = { ...theme.type.body, color: theme.colors.foreground };
  if (target === null) return <Text style={style}>{label}</Text>;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityHint={target.kind === 'external' ? CMS_COPY.opensInBrowser : undefined}
      onPress={() => openCmsLink(href)}
      hitSlop={6}
      style={{ alignSelf: 'flex-start' }}
    >
      <Text style={{ ...style, textDecorationLine: 'underline' }}>{label}</Text>
    </Pressable>
  );
}

function Faq({ question, answer }: { readonly question: string; readonly answer: string }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View
      style={{
        borderWidth: 1,
        // Card-glass colours (TASK-117u4).
        borderColor: theme.colors.borderStrong,
        backgroundColor: theme.colors.glass,
        borderRadius: theme.radius.input,
        padding: theme.space[3],
        gap: theme.space[2],
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
      >
        <Text style={{ ...theme.type.title, color: theme.colors.foreground, flex: 1 }}>
          {question}
        </Text>
        <Icon
          name={open ? 'chevron-down' : 'chevron-right'}
          size={18}
          color={theme.colors.foregroundMuted}
        />
      </Pressable>
      {open ? (
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>{answer}</Text>
      ) : null}
    </View>
  );
}
