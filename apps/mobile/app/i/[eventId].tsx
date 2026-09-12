/**
 * An invitation link — `https://jeiger.app/i/:eventId` (`CS-4`, `CS-5`).
 *
 * This route exists so the link **resolves in the app** rather than bouncing to
 * a browser. PDD §12's last line asks for exactly that: *"the Play button and
 * invitation forms resolve to the correct surface"*, and the universal-link
 * association in `app.config.ts` is what routes it here.
 *
 * ## The form itself is P56's, and building half of it would be worse
 *
 * An invitation response is a single-use signed token bound to a participant id
 * (`event.invite_expiry_hours`), a share percentage inside
 * `costshare.pct_steps`, and a counter-proposal bounded by
 * `event.counter_proposal_max_rounds`. Every one of those is a Phase-2 rule
 * this app has no module for yet, and a form that posted a share against rules
 * it did not know would be refused — after the invitee had filled it in.
 *
 * So this screen does the one thing it can do correctly: name the invitation and
 * hand the visitor to the web form, which exists and works (P53). The
 * alternative — no route — means the OS opens the browser *and* the app has a
 * dead link in its notification inbox. Recorded in PRD §12; P56 replaces this
 * body and keeps the route.
 */

import { Linking, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Button, Card, useTheme } from '@jeiger/ui-native';

import { Screen, ScreenHeader } from '@/components/Screen';
import { siteBaseUrl } from '@/lib/env';

export default function InvitationScreen() {
  const theme = useTheme();
  const { eventId, token } = useLocalSearchParams<{ eventId?: string; token?: string }>();

  // The same path the link arrived on, rebuilt from the validated origin. The
  // token travels as a query parameter and is passed through untouched: it is
  // single-use and the server is what checks it.
  const web =
    eventId === undefined
      ? siteBaseUrl()
      : `${siteBaseUrl()}/i/${encodeURIComponent(eventId)}${
          token === undefined ? '' : `?token=${encodeURIComponent(token)}`
        }`;

  return (
    <Screen scroll insetBottom testID="invitation-screen">
      <ScreenHeader title="You are invited" subtitle="Respond on the web for now" />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <Card>
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
              Cost sharing, counter-proposals and the guest list are handled on jeiger.app. The
              link below is your invitation — it works once.
            </Text>
            <Text style={{ ...theme.type.mono, color: theme.colors.foregroundSubtle }}>
              {eventId ?? 'unknown event'}
            </Text>
          </View>
        </Card>

        <Button fullWidth onPress={() => void Linking.openURL(web)} testID="open-invitation">
          Open the invitation
        </Button>

        <Button variant="secondary" fullWidth onPress={() => router.replace('/(tabs)')}>
          Not now
        </Button>
      </View>
    </Screen>
  );
}
