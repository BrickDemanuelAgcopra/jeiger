/**
 * Product pictures in water around the sign-in and sign-up forms (TASK-307,
 * PRD §12 q1510) — the web's, with its shapes, timing and choice of pictures
 * from `@jeiger/contracts`.
 *
 * The web places them anywhere clear of its card. A phone's form fills the
 * width, so here they have two places of their own: beside the logo above the
 * form, and a strip below it. Nothing is ever behind the form, whatever its
 * height becomes (a refusal, or the provider buttons arriving).
 *
 * - Decoration: hidden from assistive technology, and no touch reaches it.
 * - A set is shown once its pictures have loaded; one that fails is dropped.
 * - "Hide pictures" stops it, and Reduce Motion holds one still set (WCAG
 *   2.2.2). It also stops while another screen covers this one: a pushed screen
 *   leaves the one below it mounted.
 * - Off in a Detox run, which waits for a screen to be idle.
 */

import { useEffect, useId, useState, type ReactNode } from 'react';
import { Animated, Easing, Image, PixelRatio, View, useWindowDimensions } from 'react-native';
import { useIsFocused } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { ClipPath, Defs, Image as SvgImage, Path } from 'react-native-svg';
import {
  JEIGER_LOGO_ASPECT,
  LIQUID_BOX,
  LIQUID_KINDS,
  LIQUID_SHOW,
  liquidPath,
  pickFresh,
  placePictures,
  showcaseOf,
  type LiquidKind,
  type PicturePlacement,
  type ShowcasePicture,
} from '@jeiger/contracts';
import { Button, useReducedMotion, useTheme } from '@jeiger/ui-native';

import { FEED_DISABLED, masonryPage } from '@/lib/api/feed';
import { isEndToEndRun } from '@/lib/env';

import { BrandHero, HERO_LOGO_HEIGHT, isCore, useStorefront } from './Storefront';

const { count: COUNT, holdMs, fadeMs, staggerMs } = LIQUID_SHOW;
const SET_MS = holdMs + 2 * fadeMs + staggerMs * (COUNT - 1);
/** The strip below the form. */
const STRIP = 120;
/** Water redrawn this often: an SVG path runs on the JS thread, as the form does. */
const FRAME_MS = 50;

interface Shown {
  readonly picture: ShowcasePicture;
  readonly src: string;
  readonly kind: LiquidKind;
  readonly seed: number;
  readonly place: PicturePlacement;
  readonly band: 'top' | 'bottom';
}

interface Scene {
  readonly id: number;
  readonly shown: readonly Shown[];
}

/** The logo, the form (`children`), and the pictures around them. */
export function LiquidProducts({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const core = isCore(useStorefront());
  const insets = useSafeAreaInsets();
  const width = useWindowDimensions().width - insets.left - insets.right;
  const still = useReducedMotion();
  const focused = useIsFocused();
  const [heroHeight, setHeroHeight] = useState(0);
  const [pictures, setPictures] = useState<readonly ShowcasePicture[]>([]);
  const [scene, setScene] = useState<Scene | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (isEndToEndRun()) return undefined;
    let live = true;
    const read = async (): Promise<void> => {
      const page = await masonryPage({ limit: 40 });
      if (live && page !== FEED_DISABLED) setPictures(showcaseOf(page.items));
    };
    void read();
    return () => {
      live = false;
    };
  }, []);

  const playing = focused && !hidden && pictures.length >= LIQUID_SHOW.fewest;
  // A brand's screens have no logo above the form, so all its pictures go below.
  const topHeight = core ? heroHeight : 0;

  useEffect(() => {
    if (!playing) return undefined;
    const stop = new AbortController();
    void play({ pictures, width, topHeight, still, show: setScene, signal: stop.signal });
    return () => {
      stop.abort();
    };
  }, [pictures, playing, still, topHeight, width]);

  const band = (which: Shown['band']) =>
    !playing || scene === null
      ? null
      : scene.shown.map((item, index) =>
          item.band === which ? (
            <LiquidPicture
              key={`${String(scene.id)}:${item.picture.id}`}
              item={item}
              delay={index * staggerMs}
              still={still}
            />
          ) : null,
        );

  return (
    <>
      <View onLayout={(event) => setHeroHeight(Math.round(event.nativeEvent.layout.height))}>
        <Decoration fill>{band('top')}</Decoration>
        <BrandHero />
      </View>
      {children}
      {pictures.length < LIQUID_SHOW.fewest ? null : (
        <>
          {hidden ? null : <Decoration>{band('bottom')}</Decoration>}
          {still ? null : (
            <View style={{ alignItems: 'flex-end', paddingHorizontal: theme.space[4] }}>
              <Button
                variant="ghost"
                size="sm"
                onPress={() => {
                  setHidden((value) => !value);
                  // Shown again starts with a new set, not the one put away.
                  setScene(null);
                }}
                testID="liquid-toggle"
              >
                {hidden ? 'Show pictures' : 'Hide pictures'}
              </Button>
            </View>
          )}
        </>
      )}
    </>
  );
}

function Decoration({ fill = false, children }: { fill?: boolean; children: ReactNode }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { pointerEvents: 'none' },
        fill ? { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } : { height: STRIP },
      ]}
    >
      {children}
    </View>
  );
}

/** Set after set until `signal` aborts; one set only under Reduce Motion. */
async function play({
  pictures,
  width,
  topHeight,
  still,
  show,
  signal,
}: {
  readonly pictures: readonly ShowcasePicture[];
  readonly width: number;
  readonly topHeight: number;
  readonly still: boolean;
  readonly show: (scene: Scene) => void;
  readonly signal: AbortSignal;
}): Promise<void> {
  let usable = pictures;
  let last: readonly ShowcasePicture[] = [];

  /* oxlint-disable no-await-in-loop -- one set is shown at a time, on purpose:
     each waits for the one before it to leave. */
  for (let id = Date.now(); !signal.aborted && usable.length >= COUNT; id += 1) {
    const places = placesIn(width, topHeight);
    const picked = pickFresh(usable, last, places.length, Math.random);
    const kinds = pickFresh(LIQUID_KINDS, [], places.length, Math.random);
    const next = places.flatMap(({ band, place }, index): Shown[] => {
      const [picture, kind] = [picked[index], kinds[index]];
      if (picture === undefined || kind === undefined) return [];
      const sharp = PixelRatio.getPixelSizeForLayoutSize(place.size) > picture.small.width;
      const src = sharp ? picture.large.url : picture.small.url;
      return [{ picture, src, kind, seed: Math.random(), place, band }];
    });

    const loaded = await Promise.all(next.map(async (item) => load(item.src)));
    if (signal.aborted) return;
    const broken = new Set(
      next.flatMap((item, index) => (loaded[index] === true ? [] : [item.picture.id])),
    );
    usable = usable.filter((picture) => !broken.has(picture.id));

    const shown = next.filter((item) => !broken.has(item.picture.id));
    last = shown.map((item) => item.picture);
    show({ id, shown });
    if (still) return;
    await wait(SET_MS, signal);
  }
  /* oxlint-enable no-await-in-loop */
}

/** One or two beside the logo, the rest in the strip below the form. */
function placesIn(
  width: number,
  topHeight: number,
): readonly { readonly band: Shown['band']; readonly place: PicturePlacement }[] {
  const logo = HERO_LOGO_HEIGHT * JEIGER_LOGO_ASPECT;
  const top =
    topHeight === 0
      ? []
      : placePictures({
          area: { width, height: topHeight },
          obstacles: [{ x: (width - logo) / 2, y: 0, width: logo, height: topHeight }],
          count: Math.random() < 0.5 ? 1 : 2,
          random: Math.random,
        });
  const bottom = placePictures({
    area: { width, height: STRIP },
    obstacles: [],
    count: COUNT - top.length,
    random: Math.random,
  });
  return [
    ...top.map((place) => ({ band: 'top' as const, place })),
    ...bottom.map((place) => ({ band: 'bottom' as const, place })),
  ];
}

async function load(src: string): Promise<boolean> {
  try {
    return await Image.prefetch(src);
  } catch {
    return false;
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function LiquidPicture({
  item,
  delay,
  still,
}: {
  readonly item: Shown;
  readonly delay: number;
  readonly still: boolean;
}) {
  const theme = useTheme();
  const clip = `liquid-${useId().replaceAll(':', '')}`;
  const { kind, seed, place, src } = item;
  const [seconds, setSeconds] = useState(0);
  /** 0 before it arrives, 1 while it is whole, 2 once it has drained away. */
  const [life] = useState(() => new Animated.Value(still ? 1 : 0));

  useEffect(() => {
    if (still) {
      life.setValue(1);
      return undefined;
    }
    const turn = (toValue: number) =>
      Animated.timing(life, {
        toValue,
        duration: fadeMs,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      });
    const show = Animated.sequence([
      Animated.delay(delay),
      turn(1),
      Animated.delay(holdMs),
      turn(2),
    ]);
    show.start();
    const began = Date.now();
    const water = setInterval(() => setSeconds((Date.now() - began) / 1_000), FRAME_MS);
    return () => {
      show.stop();
      clearInterval(water);
    };
  }, [delay, life, still]);

  const outline = liquidPath(kind, seed, seconds);

  return (
    <Animated.View
      testID="liquid-picture"
      style={{
        position: 'absolute',
        left: place.x,
        top: place.y,
        width: place.size,
        height: place.size,
        opacity: life.interpolate({ inputRange: [0, 1, 2], outputRange: [0, 1, 0] }),
        transform: [
          { translateY: life.interpolate({ inputRange: [0, 1, 2], outputRange: [14, 0, 10] }) },
          { scale: life.interpolate({ inputRange: [0, 1, 2], outputRange: [0.6, 1, 0.75] }) },
        ],
      }}
    >
      <Svg width="100%" height="100%" viewBox={`0 0 ${String(LIQUID_BOX)} ${String(LIQUID_BOX)}`}>
        <Defs>
          <ClipPath id={clip}>
            <Path d={outline} />
          </ClipPath>
        </Defs>
        {/* The rule is read from what is clipped, not from the clip: a ripple's rings are holes. */}
        <SvgImage
          href={{ uri: src }}
          width={LIQUID_BOX}
          height={LIQUID_BOX}
          preserveAspectRatio="xMidYMid slice"
          clipPath={`url(#${clip})`}
          clipRule="evenodd"
        />
        {/* The light water catches at its edge. */}
        <Path
          d={outline}
          fill="none"
          stroke={theme.colors.foreground}
          strokeOpacity={0.4}
          strokeWidth={1.5}
        />
      </Svg>
    </Animated.View>
  );
}
