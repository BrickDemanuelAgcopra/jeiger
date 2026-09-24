/**
 * `jeiger://events/:eventId/ticket` — the code to show at the door (`RSVP-3`;
 * P86c · TASK-086c).
 *
 * A screen of its own and a **button**, not a read, for the reason the gift
 * code's is: minting replaces the stored hash, so a screen that minted on
 * focus would invalidate the code in somebody's hand every time they came back
 * to it. The token lives in this screen's state and nowhere else — not the
 * keychain, not a log — and showing it again retires the one before, which the
 * screen says before the button is pressed.
 *
 * Refusals are the API's: `checkin_not_attending` for somebody who is not on
 * the list, `checkin_unavailable` where the `qr_checkin` flag is off. Neither
 * is predicted here, because "are you coming" is a read under the API's own
 * rules.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Button, qrCode, useTheme } from '@jeiger/ui-native';
import type { AttendeeQr as AttendeeQrView } from '@jeiger/contracts';

import { AttendeeQr } from '@/components/events/AttendeeQr';
import { Screen, ScreenHeader } from '@/components/Screen';
import { mintAttendeeCode } from '@/lib/api/attendance';
import { describeError } from '@/lib/api/describe';

export default function AttendeeTicketScreen() {
  const theme = useTheme();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const [code, setCode] = useState<AttendeeQrView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const show = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setCode(await mintAttendeeCode(String(eventId)));
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [eventId]);

  return (
    <Screen insetBottom testID="attendee-ticket-screen">
      <ScreenHeader title="Your code" />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
        {code === null ? (
          <Text style={caption}>
            Your code is made when you ask for it, and asking again replaces the last one — so a
            screenshot somebody else has stops working.
          </Text>
        ) : (
          <View style={{ gap: theme.space[3], alignItems: 'center' }}>
            <View
              style={{
                padding: theme.space[4],
                borderRadius: theme.radius.card,
                backgroundColor: qrCode.light,
              }}
            >
              <AttendeeQr value={code.token} testID="attendee-qr" />
            </View>
            <Text style={caption}>If the scanner cannot read it</Text>
            <Text
              selectable
              style={{ ...theme.type.body, color: theme.colors.foreground }}
              testID="attendee-token"
            >
              {code.token}
            </Text>
            <Text style={caption}>Asking for a new code makes this one stop working.</Text>
          </View>
        )}

        {error === null ? null : (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
            {error}
          </Text>
        )}

        <Button
          variant={code === null ? 'primary' : 'secondary'}
          loading={busy}
          onPress={() => void show()}
          testID="mint-code"
        >
          {code === null ? 'Show my code' : 'Show a new code'}
        </Button>
      </ScrollView>
    </Screen>
  );
}
