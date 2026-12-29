/**
 * An upgraded profile on the phone's listing screen (TASK-328 · `PAGE-2`).
 *
 * The logo, the photo slideshow, the highlights, "Meet the owner" and the
 * Verified licence badge with what stands behind it — each drawn only when the
 * listing's own answer carries it (`profileUpgradesOf`), so a listing without
 * the upgrade shows none of this and costs no request.
 *
 * Pictures are read like every other picture on the phone (`productPhotos`):
 * one the media pipeline has not approved does not resolve, and one marked
 * sensitive is left out here — a strip has nowhere to put a cover. The
 * slideshow's one video is a tile with a Play button (`ProfileVideo`): nothing
 * of it loads until somebody asks.
 *
 * The custom call to action is not drawn here: it is one of the screen's own
 * buttons, reworded, so the listing screen's action row draws it.
 */

import { useEffect, useState } from 'react';
import { PixelRatio, ScrollView, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { highlightLabel, type PublicLicence } from '@jeiger/contracts';
import { Badge, GlassSurface, useTheme } from '@jeiger/ui-native';

import { listingLicence } from '@/lib/api/discovery';
import { ProfileVideo } from '@/components/ProfileVideo';
import { productPhotos, type ProductPhoto } from '@/lib/product-photos';
import { slideshowSlides, type Slide } from '@/lib/profile-media';
import { hasProfileUpgrades, type ProfileUpgradesView } from '@/lib/profile-upgrades';

const LOGO = 56;
const SLIDE_WIDTH = 220;
const SLIDE_HEIGHT = 140;

/** The licence's facts as label and value, leaving out what was not given. */
export function licenceRows(licence: PublicLicence): readonly (readonly [string, string])[] {
  const rows: (readonly [string, string | null])[] = [
    ['Licensed for', licence.trade],
    ['Issued by', licence.issuingAuthority],
    ['Valid in', licence.region],
    ['Licence number', licence.number],
    ['Expires', licence.expiresAt === null ? null : licence.expiresAt.slice(0, 10)],
  ];
  return rows.filter((row): row is readonly [string, string] => row[1] !== null && row[1] !== '');
}

export function ProfileUpgrades({
  businessId,
  businessName,
  view,
}: {
  readonly businessId: string;
  readonly businessName: string;
  readonly view: ProfileUpgradesView;
}): React.JSX.Element | null {
  const theme = useTheme();
  const [logo, setLogo] = useState<ProductPhoto | null>(null);
  const [slides, setSlides] = useState<readonly Slide[]>([]);
  const [licence, setLicence] = useState<PublicLicence | null>(null);
  const slideKey = view.slideshowMediaIds.join(',');

  useEffect(() => {
    const ids = slideKey.length === 0 ? [] : slideKey.split(',');
    // Nothing to read for a listing with no upgrade: no request, and no state set.
    if (view.logoMediaId === null && ids.length === 0 && !view.licensed) return undefined;
    let live = true;
    void (async () => {
      const [logoPhotos, slideshow, read] = await Promise.all([
        view.logoMediaId === null
          ? Promise.resolve([])
          : productPhotos([view.logoMediaId], PixelRatio.getPixelSizeForLayoutSize(LOGO)),
        ids.length === 0
          ? Promise.resolve([])
          : slideshowSlides(ids, PixelRatio.getPixelSizeForLayoutSize(SLIDE_WIDTH)),
        view.licensed ? listingLicence(businessId) : Promise.resolve(null),
      ]);
      if (!live) return;
      setLogo(logoPhotos.find((photo) => !photo.sensitive) ?? null);
      // In the owner's order, which the read does not promise.
      const byId = new Map(
        slideshow.map((slide) => [slide.kind === 'photo' ? slide.photo.id : slide.video.id, slide]),
      );
      setSlides(
        ids.flatMap((id) => {
          const slide = byId.get(id);
          return slide === undefined ? [] : [slide];
        }),
      );
      setLicence(read);
    })();
    return () => {
      live = false;
    };
  }, [businessId, view.logoMediaId, view.licensed, slideKey]);

  if (!hasProfileUpgrades(view)) return null;

  return (
    <View style={{ gap: theme.space[4] }} testID="profile-upgrades">
      {logo === null && !view.licensed ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}>
          {logo === null ? null : (
            <Image
              source={{ uri: logo.url }}
              accessibilityLabel={`${businessName} logo`}
              contentFit="contain"
              style={{ width: LOGO, height: LOGO, borderRadius: theme.radius.input }}
              testID="profile-logo"
            />
          )}
          {view.licensed ? (
            <Badge tone="solid" testID="profile-licensed">
              Verified licence
            </Badge>
          ) : null}
        </View>
      )}

      {licence === null ? null : (
        <GlassSurface testID="profile-licence">
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
              Licence details
            </Text>
            {licenceRows(licence).map(([label, value]) => (
              <View key={label} style={{ flexDirection: 'row', gap: theme.space[2] }}>
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                  {label}
                </Text>
                <Text
                  style={{ ...theme.type.bodySm, color: theme.colors.foreground, flexShrink: 1 }}
                >
                  {value}
                </Text>
              </View>
            ))}
          </View>
        </GlassSurface>
      )}

      {slides.length === 0 ? null : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          accessibilityLabel={
            slides.some((slide) => slide.kind === 'video')
              ? `Photos and video from ${businessName}`
              : `Photos from ${businessName}`
          }
          contentContainerStyle={{ gap: theme.space[2] }}
          testID="profile-slideshow"
        >
          {slides.map((slide) =>
            slide.kind === 'video' ? (
              <ProfileVideo
                key={slide.video.id}
                video={slide.video}
                label={`Video from ${businessName}`}
                width={SLIDE_WIDTH}
                height={SLIDE_HEIGHT}
              />
            ) : (
              <Image
                key={slide.photo.id}
                source={{ uri: slide.photo.url }}
                accessible={false}
                contentFit="cover"
                style={{
                  width: SLIDE_WIDTH,
                  height: SLIDE_HEIGHT,
                  borderRadius: theme.radius.input,
                }}
              />
            ),
          )}
        </ScrollView>
      )}

      {view.highlights.length === 0 ? null : (
        <View
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
          testID="profile-highlights"
        >
          {view.highlights.map((key) => (
            <Badge key={key} size="sm">
              {highlightLabel(key)}
            </Badge>
          ))}
        </View>
      )}

      {view.owner === null ? null : (
        <GlassSurface testID="profile-owner">
          <View style={{ gap: theme.space[1] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              Meet the owner
            </Text>
            <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
              {view.owner.name}
            </Text>
            {view.owner.role === null ? null : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {view.owner.role}
              </Text>
            )}
            {view.owner.bio === null ? null : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                {view.owner.bio}
              </Text>
            )}
          </View>
        </GlassSurface>
      )}
    </View>
  );
}
