/**
 * The People deck's way into Bee, for a person in the pilot's `bee` arm
 * (TASK-105e · `DATE-7`; ADR-161). The web's `BeeInvite`, natively.
 *
 * Drawn only where `GET /me/dating/bee` answered `offered: true`. The deck
 * stays below it: no document removes the People deck from the pilot, and Bee
 * proposes from the same pool (PRD §12 q1089).
 */

import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button, useTheme } from '@jeiger/ui-native';

import { BEE_COPY } from '@/lib/bee-copy';

const COPY = BEE_COPY.invite;

export function BeeInvite({
  complete,
}: {
  /** Whether the questionnaire is complete — then Bee has proposals to show. */
  readonly complete: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        gap: theme.space[2],
        padding: theme.space[4],
        borderRadius: theme.radius.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surfaceMuted,
      }}
      testID="bee-invite"
    >
      <Text accessibilityRole="header" style={{ ...theme.type.h3, color: theme.colors.foreground }}>
        {COPY.heading}
      </Text>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{COPY.body}</Text>
      <View style={{ flexDirection: 'row' }}>
        <Button
          size="sm"
          variant="uv"
          onPress={() => router.push('/dating/bee')}
          testID="bee-invite-open"
        >
          {complete ? COPY.open : COPY.start}
        </Button>
      </View>
    </View>
  );
}
