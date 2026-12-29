/**
 * `jeiger://biz/:slug/portfolio` — a business's past work (TASK-328 ·
 * `PAGE-1`, `PAGE-2`; the web's `/biz/:slug/portfolio`).
 *
 * Published albums only, in the order the business set, and nothing at all
 * when the owner's plan no longer carries the portfolio: the API answers an
 * empty list rather than a refusal, and the listing screen offers this screen
 * only when there is an album.
 *
 * Before and after are a pair, and the words say which is which: a screen
 * reader has no "left one" to compare against. A cost is a range of what a
 * job like this cost (`portfolioCostRange`, the web's rule) — never a quote.
 * A photo marked sensitive is left out: a tile has no room for a cover.
 */

import { useCallback } from 'react';
import { PixelRatio, ScrollView, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { useLocalSearchParams } from 'expo-router';
import type { PortfolioAlbum } from '@jeiger/contracts';
import { GlassSurface, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { publishedPortfolio } from '@/lib/api/business-page';
import { business } from '@/lib/api/discovery';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { firstParam } from '@/lib/listing-routes';
import { PORTFOLIO_ROLE_LABEL, albumFacts } from '@/lib/portfolio-copy';
import { productPhotos, type ProductPhoto } from '@/lib/product-photos';

const TILE = 150;

interface Loaded {
  readonly name: string;
  readonly albums: readonly PortfolioAlbum[];
  readonly photos: ReadonlyMap<string, ProductPhoto>;
}

export default function BusinessPortfolioScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ slug: string }>();
  const slug = firstParam(params.slug);

  const load = useCallback(async (): Promise<Loaded> => {
    const listing = await business(slug ?? '');
    const albums = await publishedPortfolio(listing.slug);
    // Every photo of every album in one pass: a before/after set often reuses a shot.
    const photos = await productPhotos(
      albums.flatMap((album) => album.items.map((item) => item.mediaId)),
      PixelRatio.getPixelSizeForLayoutSize(TILE),
    );
    return {
      name: listing.name,
      albums,
      photos: new Map(photos.filter((photo) => !photo.sensitive).map((photo) => [photo.id, photo])),
    };
  }, [slug]);
  const read = useDatingRead(load);
  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };

  if (read.value === undefined) {
    return (
      <Screen testID="portfolio-screen">
        <ScreenHeader title="Portfolio" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { name, albums, photos } = read.value;
  return (
    <Screen insetBottom testID="portfolio-screen">
      <ScreenHeader title="Portfolio" subtitle={name} />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
        {albums.length === 0 ? (
          <Text style={muted} testID="portfolio-empty">
            This business has not added any work yet.
          </Text>
        ) : (
          albums.map((album) => {
            const facts = albumFacts(album);
            return (
              <GlassSurface key={album.id} testID={`portfolio-album-${album.id}`}>
                <View style={{ gap: theme.space[3] }}>
                  <Text
                    accessibilityRole="header"
                    style={{ ...theme.type.h3, color: theme.colors.foreground }}
                  >
                    {album.title}
                  </Text>
                  {album.description === null ? null : (
                    <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                      {album.description}
                    </Text>
                  )}
                  {facts === null ? null : (
                    <Text style={muted} testID="portfolio-facts">
                      {facts}
                    </Text>
                  )}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                    {album.items.map((item) => {
                      const photo = photos.get(item.mediaId);
                      if (photo === undefined) return null;
                      const role = PORTFOLIO_ROLE_LABEL[item.role];
                      return (
                        <View key={item.id} style={{ width: TILE, gap: theme.space[1] }}>
                          <Image
                            source={{ uri: photo.url }}
                            accessibilityLabel={
                              item.caption === null ? role : `${role}: ${item.caption}`
                            }
                            contentFit="cover"
                            style={{
                              width: TILE,
                              height: TILE,
                              borderRadius: theme.radius.input,
                            }}
                          />
                          <Text style={caption}>{role}</Text>
                          {item.caption === null ? null : (
                            <Text style={{ ...theme.type.caption, color: theme.colors.foreground }}>
                              {item.caption}
                            </Text>
                          )}
                        </View>
                      );
                    })}
                  </View>
                  {album.cta === null ? null : (
                    <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
                      {album.cta.label}
                    </Text>
                  )}
                </View>
              </GlassSurface>
            );
          })
        )}
      </ScrollView>
    </Screen>
  );
}
