/**
 * Rate a product from the phone (TASK-182 · `HOME-3`, PRD §12 q1292).
 *
 * The product screen's Rate used to be a dead end: the feed sent Rate there
 * "where the review composer lives", and the screen had no composer. This is
 * the one-tap rating the web's RateDialog is: as many stars as
 * `review.rating_scale_max` (served on the product view as `ratingScaleMax`),
 * opened on the viewer's own rating, saved with `PUT /products/:id/rating`.
 *
 * ## The stars fill left to right
 *
 * One shared value, `progress`, eases from the old rating to the new one; each
 * star's fill is `progress − index`, clamped, as opacity and scale — transform
 * and opacity only, and about 30 ms per star because the duration grows with
 * the distance. Under Reduce Motion it jumps (WCAG 2.3.3).
 *
 * The caller keys it per opening, so each opening starts from the viewer's own
 * rating (`initialRating`) without an effect copying props into state.
 *
 * A radio group to assistive tech: each star is a `radio` with its own name and
 * `checked` state, so a screen reader hears "4 stars, selected", not "star".
 */

import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { Button, Icon, Sheet, useReducedMotion, useTheme } from '@jeiger/ui-native';

/** The ease per star, so a rating fills left to right (≈ the web's 30 ms stagger). */
const PER_STAR_MS = 30;
const BASE_MS = 120;

export interface RatingSheetProps {
  readonly open: boolean;
  readonly productName: string;
  /** `review.rating_scale_max`. */
  readonly scaleMax: number;
  /** The viewer's own rating, or `null` until they rate it. */
  readonly initialRating: number | null;
  readonly saving?: boolean;
  readonly onSave: (rating: number) => void;
  readonly onClose: () => void;
}

export function RatingSheet({
  open,
  productName,
  scaleMax,
  initialRating,
  saving = false,
  onSave,
  onClose,
}: RatingSheetProps) {
  const theme = useTheme();
  const reducedMotion = useReducedMotion();
  const [chosen, setChosen] = useState<number | null>(initialRating);
  const progress = useSharedValue(initialRating ?? 0);

  useEffect(() => {
    const to = chosen ?? 0;
    const distance = Math.abs(to - progress.get());
    progress.set(
      reducedMotion ? to : withTiming(to, { duration: BASE_MS + PER_STAR_MS * distance }),
    );
  }, [chosen, progress, reducedMotion]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Rate ${productName}`}
      description={`One to ${scaleMax} stars.`}
      testID="rating-sheet"
    >
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Your rating"
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[1] }}
      >
        {Array.from({ length: scaleMax }, (_, index) => {
          const value = index + 1;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={`${value} ${value === 1 ? 'star' : 'stars'}`}
              accessibilityState={{ checked: chosen === value }}
              hitSlop={4}
              onPress={() => setChosen(value)}
              testID={`rating-star-${value}`}
            >
              <Star index={index} progress={progress} size={32} />
            </Pressable>
          );
        })}
      </View>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
        {chosen === null ? 'Choose a rating.' : `${chosen} of ${scaleMax}`}
      </Text>
      <Button
        fullWidth
        disabled={chosen === null}
        loading={saving}
        onPress={() => {
          if (chosen !== null) onSave(chosen);
        }}
        testID="rating-save"
      >
        Save rating
      </Button>
    </Sheet>
  );
}

/** One star: an outline, and a filled copy whose opacity and scale follow `progress`. */
function Star({
  index,
  progress,
  size,
}: {
  readonly index: number;
  readonly progress: SharedValue<number>;
  readonly size: number;
}) {
  const theme = useTheme();
  const fill = useAnimatedStyle(() => {
    const amount = Math.min(1, Math.max(0, progress.get() - index));
    return { opacity: amount, transform: [{ scale: 0.6 + 0.4 * amount }] };
  });

  return (
    <View style={{ width: size, height: size }}>
      <Icon name="star" size={size} color={theme.colors.border} />
      <Animated.View style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }, fill]}>
        <Icon name="star" size={size} color={theme.colors.brand} fill={theme.colors.brand} />
      </Animated.View>
    </View>
  );
}
