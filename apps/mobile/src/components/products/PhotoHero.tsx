/**
 * The product's photograph, three quarters of the screen (owner, 2026-12-26,
 * TASK-304), laid out as a Pinterest Pin's: rounded, a sliver off the edges,
 * swiped sideways when there are several, and tapped to see it whole.
 *
 * The frame is a fixed share of the screen, so a photograph is cropped to fill
 * it — unless that would lose about half of it (a wide shot in a tall frame),
 * when the whole photograph is drawn over a blurred copy of itself instead.
 */

import { useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Icon, IconButton, useTheme } from '@jeiger/ui-native';

import type { ProductPhoto } from '@/lib/product-photos';

/** How much of the screen's height the photograph takes. */
export const HERO_SCREEN_SHARE = 0.75;
/** Less of the picture than this left after cropping, and it is fitted instead. */
const MIN_VISIBLE_SHARE = 0.55;
/** `expo-image`'s blur, strong enough that a held photo cannot be made out. */
const BLUR = 60;

/** Whether cropping `aspect` (height over width) to the frame keeps enough of it. */
export function fillsFrame(aspect: number, frameAspect: number): boolean {
  return Math.min(aspect / frameAspect, frameAspect / aspect) >= MIN_VISIBLE_SHARE;
}

export function PhotoHero({
  photos,
  name,
  loading,
  inset,
}: {
  /** The photos, or none: `loading` says whether they may still come. */
  readonly photos: readonly ProductPhoto[];
  readonly name: string;
  readonly loading: boolean;
  /** The gap left at each side of the screen. */
  readonly inset: number;
}) {
  const theme = useTheme();
  const window = useWindowDimensions();
  const [index, setIndex] = useState(0);
  const [viewing, setViewing] = useState(false);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());

  const width = window.width - inset * 2;
  const height = Math.round(window.height * HERO_SCREEN_SHARE);
  const held = (photo: ProductPhoto): boolean => photo.sensitive && !revealed.has(photo.id);

  return (
    <View
      testID="product-hero"
      style={{
        width,
        height,
        borderRadius: theme.radius.xl,
        borderCurve: 'continuous',
        overflow: 'hidden',
        backgroundColor: theme.colors.surfaceMuted,
      }}
    >
      {photos.length === 0 ? (
        <View
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: theme.space[2] }}
          testID={loading ? 'product-hero-loading' : 'product-hero-empty'}
        >
          {loading ? null : (
            <>
              <Icon name="package" size={theme.space[10]} color={theme.colors.foregroundSubtle} />
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                No photo yet
              </Text>
            </>
          )}
        </View>
      ) : (
        <ScrollView
          horizontal
          pagingEnabled
          nestedScrollEnabled
          scrollEnabled={photos.length > 1}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(event) =>
            setIndex(Math.round(event.nativeEvent.contentOffset.x / width))
          }
        >
          {photos.map((photo, position) => {
            const hidden = held(photo);
            const fills = fillsFrame(photo.aspect, height / width);
            return (
              <Pressable
                key={photo.id}
                accessibilityRole="imagebutton"
                accessibilityLabel={
                  hidden
                    ? 'This photo may be sensitive. Show it.'
                    : photos.length === 1
                      ? `${name}, photo`
                      : `${name}, photo ${position + 1} of ${photos.length}`
                }
                onPress={() => {
                  if (hidden) setRevealed((current) => new Set([...current, photo.id]));
                  else setViewing(true);
                }}
                testID={`product-photo-${position}`}
                style={{ width, height }}
              >
                {hidden || !fills ? (
                  <Image
                    source={{ uri: photo.previewUrl }}
                    blurRadius={BLUR}
                    contentFit="cover"
                    accessible={false}
                    style={{ position: 'absolute', width, height }}
                  />
                ) : null}
                {hidden ? (
                  <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                    <View pointerEvents="none">
                      <Button variant="secondary" size="sm">
                        Sensitive photo · Show
                      </Button>
                    </View>
                  </View>
                ) : (
                  <Image
                    source={{ uri: photo.url }}
                    placeholder={{ uri: photo.previewUrl }}
                    placeholderContentFit={fills ? 'cover' : 'contain'}
                    contentFit={fills ? 'cover' : 'contain'}
                    transition={theme.motion.fast}
                    accessible={false}
                    style={{ width, height }}
                  />
                )}
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {photos.length < 2 ? null : (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            bottom: theme.space[3],
            alignSelf: 'center',
            flexDirection: 'row',
            gap: theme.space[1],
            paddingHorizontal: theme.space[2],
            paddingVertical: theme.space[1],
            borderRadius: theme.radius.pill,
            backgroundColor: theme.colors.glass,
          }}
        >
          {photos.map((photo, position) => (
            <View
              key={photo.id}
              style={{
                width: theme.space[2],
                height: theme.space[2],
                borderRadius: theme.radius.pill,
                backgroundColor:
                  position === index ? theme.colors.foreground : theme.colors.borderStrong,
              }}
            />
          ))}
        </View>
      )}

      <PhotoViewer
        photo={viewing ? (photos[index] ?? null) : null}
        name={name}
        onClose={() => setViewing(false)}
      />
    </View>
  );
}

/** The whole photograph, uncropped, over the dark canvas. */
function PhotoViewer({
  photo,
  name,
  onClose,
}: {
  readonly photo: ProductPhoto | null;
  readonly name: string;
  readonly onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={photo !== null}
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View style={{ flex: 1, backgroundColor: theme.colors.canvas }} testID="photo-viewer">
        {photo === null ? null : (
          <Image
            source={{ uri: photo.url }}
            contentFit="contain"
            accessibilityLabel={name}
            style={{ flex: 1 }}
          />
        )}
        <View
          style={{
            position: 'absolute',
            top: insets.top + theme.space[2],
            right: theme.space[3],
          }}
        >
          <IconButton label="Close photo" onPress={onClose} testID="photo-viewer-close">
            <Icon name="x" color={theme.colors.foreground} />
          </IconButton>
        </View>
      </View>
    </Modal>
  );
}
