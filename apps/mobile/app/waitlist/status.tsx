/**
 * `https://jeiger.com/waitlist/status?t=…` — the live-status link a party with
 * **no account** is texted (P94e · TASK-094e · `RST-1`; the web's
 * `/waitlist/status`).
 *
 * This screen exists because the phone claims every path on its host
 * (`app.config.ts`: `pathPrefix: '/'`): without it, tapping the texted link on
 * a phone with JEIGER installed opened `/waitlist/[partyId]` with `status` as
 * the party's id — a signed-in read of a party that is not an id. A literal
 * route beats the dynamic one beside it in Expo Router, and a test asserts the
 * file is here.
 *
 * **The link is the identity, so the session is left out** (P53, P56): the
 * read and the leave go out with no `Authorization` header, and a signed-in
 * phone following a forwarded link is shown the party the link names, nothing
 * of its own. Reading never spends the token. Every refusal reads the same —
 * expired, replaced by a newer message, or never real — because telling them
 * apart would tell a guesser which guesses were close. Polled like the
 * signed-in screen (q540), and only while the party is still in line.
 */

import { useCallback } from 'react';
import { ScrollView, Text } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { isActiveWaitlistStatus } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { LiveStatus, WAITLIST_POLL_MS } from '@/components/restaurant/LiveStatus';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { leaveByToken, waitlistByToken } from '@/lib/api/restaurant';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { readTokenParam } from '@/lib/restaurant-routes';

const LINK_DEAD =
  'This link no longer works. Each message we send carries a new one — check the most recent text, or ask a member of staff.';

export default function WaitlistStatusLinkScreen() {
  const theme = useTheme();
  const { t } = useLocalSearchParams<{ t?: string }>();
  const token = readTokenParam(t);
  const load = useCallback(() => waitlistByToken(token), [token]);
  const read = useDatingRead(load);
  const { reload } = read;

  const active = read.value?.kind === 'ok' && isActiveWaitlistStatus(read.value.party.status);
  useFocusEffect(
    useCallback(() => {
      if (!active) return undefined;
      const tick = setInterval(() => void reload(), WAITLIST_POLL_MS);
      return () => clearInterval(tick);
    }, [active, reload]),
  );

  return (
    <Screen testID="waitlist-link-screen">
      <ScreenHeader
        title="Your place in the line"
        {...(read.value?.kind === 'ok' && read.value.party.businessName !== null
          ? { subtitle: read.value.party.businessName }
          : {})}
      />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          {read.value.kind === 'not_found' || token === undefined ? (
            <Text style={theme.type.body} testID="waitlist-link-dead">
              {LINK_DEAD}
            </Text>
          ) : (
            <LiveStatus
              party={read.value.party}
              onLeave={async () => {
                try {
                  const left = await leaveByToken(token);
                  if (left.kind === 'not_found') return LINK_DEAD;
                  await reload();
                  return null;
                } catch (caught) {
                  return describeError(caught);
                }
              }}
            />
          )}
        </ScrollView>
      )}
    </Screen>
  );
}
