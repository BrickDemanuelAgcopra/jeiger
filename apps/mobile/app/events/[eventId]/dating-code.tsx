/**
 * `jeiger://events/:eventId/dating-code` — your Instant Match code for this
 * event (`EVT-10`; P87f · TASK-087f, over P87c's API; ADR-108).
 *
 * ## This is not the code you show at the door
 *
 * `/events/:id/ticket` mints an **attendance** token an organizer scans to
 * check you in (`RSVP-3`). This one introduces you to another attendee. They
 * are different credentials at the same event, minted by different routes and
 * drawn by different screens, and showing the wrong one at the wrong moment is
 * the failure both sets of words exist to prevent — so neither screen links to
 * the other and neither uses the other's component.
 *
 * ## Showing the code is the consent, so it is single-use
 *
 * You press nothing when somebody scans it: the first scan makes the match and
 * spends the code (q670). So the screen says that before the button is pressed,
 * and a **button** rather than a read is what mints — asking again replaces
 * what you were showing, and a screen that minted on focus would invalidate the
 * code in somebody's hand every time you came back to it (the ticket screen's
 * rule, for the same reason).
 *
 * The code lives in this screen's state and nowhere else: not the keychain, not
 * a log. The keychain is for something the app must have again later, and a
 * value the next ask replaces is not that.
 *
 * ## The window is the API's answer, not this screen's arithmetic
 *
 * Minting is deliberately allowed **before** the window opens, precisely so
 * this screen can say "scanning opens at 19:00" rather than only refusing. The
 * answer carries `opensAt`, `closesAt` and `open`, and nothing here recomputes
 * them — `instantMatchWindow` is the service's, resolved against a config row
 * (`dating.instant_match_rules`) this app cannot read.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { EventDatingCode } from '@jeiger/contracts';
import { Button, qrCode, useTheme } from '@jeiger/ui-native';

import { CodeQr } from '@/components/CodeQr';
import { Notice } from '@/components/dating/parts';
import { Screen, ScreenHeader } from '@/components/Screen';
import { mintDatingCode } from '@/lib/api/instant-match';
import { refusalOf } from '@/lib/api/refusal';

/** A time somebody reads off a screen while standing in a room. */
function at(iso: string | null): string | null {
  if (iso === null) return null;
  const when = new Date(iso);
  return Number.isNaN(when.getTime())
    ? null
    : when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export default function DatingCodeScreen() {
  const theme = useTheme();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const id = String(eventId);

  const [code, setCode] = useState<EventDatingCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ code: string; message: string } | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const show = useCallback(async (): Promise<void> => {
    setBusy(true);
    setRefusal(null);
    try {
      setCode(await mintDatingCode(id));
    } catch (caught) {
      const refused = refusalOf(caught, 'Your code could not be made.');
      setCode(null);
      setRefusal({ code: refused.code, message: refused.message });
    } finally {
      setBusy(false);
    }
  }, [id]);

  const opens = at(code?.opensAt ?? null);
  const closes = at(code?.closesAt ?? null);

  return (
    <Screen insetBottom testID="dating-code-screen">
      <ScreenHeader title="Instant Match" />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
        {code === null ? (
          <Text style={caption}>
            Show this code to somebody you have met here. The first person who scans it is matched
            with you, and the code is used up — so it is made when you ask for it, and asking again
            replaces the last one.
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
              <CodeQr
                value={code.code}
                label="Your Instant Match code as a QR code"
                testID="dating-code-qr"
              />
            </View>
            <Text style={caption}>If their camera cannot read it</Text>
            <Text
              selectable
              style={{ ...theme.type.body, color: theme.colors.foreground }}
              testID="dating-code-text"
            >
              {code.code}
            </Text>
            {/*
             * `open` is the server's answer at the moment it minted, and the
             * two instants are what let this say something useful rather than
             * only "not yet".
             */}
            <Text style={caption} testID="dating-code-window">
              {code.open
                ? closes === null
                  ? 'Scanning is open.'
                  : `Scanning is open until ${closes}.`
                : opens === null
                  ? 'Scanning is not open for this event.'
                  : `Scanning opens at ${opens}.`}
            </Text>
            <Text style={caption}>
              Asking for a new code makes this one stop working. One scan uses it up.
            </Text>
          </View>
        )}

        {refusal === null ? null : refusal.code === 'mode' ? (
          <Notice
            tone="uv"
            testID="dating-code-mode-off"
            action={
              <Button size="sm" variant="uv" onPress={() => router.push('/settings')}>
                Go to settings
              </Button>
            }
          >
            Turn on Date Mode to use Instant Match here.
          </Notice>
        ) : (
          <Notice testID="dating-code-refused">{refusal.message}</Notice>
        )}

        <Button
          variant={code === null ? 'primary' : 'secondary'}
          loading={busy}
          onPress={() => void show()}
          testID="dating-code-mint"
        >
          {code === null ? 'Show my code' : 'Show a new code'}
        </Button>

        <Button
          variant="ghost"
          onPress={() => router.push(`/events/${encodeURIComponent(id)}/scan`)}
          testID="dating-code-open-scanner"
        >
          Scan somebody else’s code
        </Button>
      </ScrollView>
    </Screen>
  );
}
