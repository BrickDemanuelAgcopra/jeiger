/**
 * A member's JEIGER ratings on their profile (TASK-248d, `TRN-12`, PRD §12
 * q1453; the web twin is `components/tournaments/jeiger-rating.tsx`): one line
 * per sport and a sentence saying it is JEIGER's own rating, not DUPR, UTR or
 * USATT. Draws nothing when there is no rating to show.
 */

import { Text, View } from 'react-native';
import type { TournamentRatingsResponse } from '@jeiger/contracts';
import { GlassSurface, useTheme } from '@jeiger/ui-native';

import { ratingCopy, ratingLine } from '@/lib/tournament-rating-copy';

export function JeigerRating({
  ratings,
}: {
  readonly ratings: TournamentRatingsResponse | null;
}): React.JSX.Element | null {
  const theme = useTheme();
  if (ratings === null || ratings.ratings.length === 0) return null;
  const copy = ratingCopy();
  return (
    <GlassSurface>
      <View style={{ gap: theme.space[2] }} testID="jeiger-rating">
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.h3, color: theme.colors.foreground }}
        >
          {copy.title}
        </Text>
        {ratings.ratings.map((rating) => (
          <Text
            key={rating.sport}
            style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
            testID={`jeiger-rating-${rating.sport}`}
          >
            {ratingLine(rating)}
          </Text>
        ))}
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          {copy.note}
        </Text>
      </View>
    </GlassSurface>
  );
}
