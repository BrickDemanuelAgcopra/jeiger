/**
 * `jeiger://waitlist/:partyId` — my live place in a restaurant's line (P94e ·
 * TASK-094e · `RST-1`; the web's `/waitlist/:id`).
 *
 * The path is not a free choice: it is `RESTAURANT_DEEP_LINK_TEMPLATES
 * .waitlistParty`, what the seeded waitlist copy's push opens, so "your table
 * is ready" lands here. `test/p94e-restaurant.test.tsx` resolves the template
 * to this file.
 *
 * **Polled, not pushed** (PRD §12 q540): the line moves when a host acts, so
 * the screen re-reads every twenty seconds while it is focused and the party is
 * still in line, and stops once it is not — a closed party's status never
 * changes again. A push about this party re-reads it too, on focus.
 */

import { useCallback } from 'react';
import { ScrollView, Text } from 'react-native';
import { Link, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { isActiveWaitlistStatus } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { LiveStatus, WAITLIST_POLL_MS } from '@/components/restaurant/LiveStatus';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { isRefused } from '@/lib/api/refusal';
import { leaveWaitlist, myWaitlistParty } from '@/lib/api/restaurant';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { MY_BOOKINGS_PATH } from '@/lib/restaurant-routes';

export default function WaitlistPartyScreen() {
  const theme = useTheme();
  const { partyId, joined } = useLocalSearchParams<{ partyId: string; joined?: string }>();
  const load = useCallback(() => myWaitlistParty(partyId), [partyId]);
  const read = useDatingRead(load);
  const { reload } = read;

  const party =
    read.value === undefined || read.value === null || isRefused(read.value) ? null : read.value;
  const active = party !== null && isActiveWaitlistStatus(party.status);

  useFocusEffect(
    useCallback(() => {
      if (!active) return undefined;
      const tick = setInterval(() => void reload(), WAITLIST_POLL_MS);
      return () => clearInterval(tick);
    }, [active, reload]),
  );

  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <Screen testID="waitlist-party-screen">
      <ScreenHeader
        title="Your place in the line"
        {...(party?.businessName == null ? {} : { subtitle: party.businessName })}
      />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          {read.value === null ? (
            <Text style={caption} testID="waitlist-missing">
              This place in line is not yours, or no longer exists.
            </Text>
          ) : isRefused(read.value) ? (
            <Text style={caption}>{read.value.message}</Text>
          ) : (
            <>
              {/*
                Said once, on arrival from the join form: `WaitlistParty`
                carries no contact, so only the form knew whether a number was
                given. `joined` is a closed value, checked against literals.
              */}
              {joined === 'text' || joined === 'call' ? (
                <Text accessibilityLiveRegion="polite" style={caption} testID="waitlist-sms">
                  {joined === 'text'
                    ? 'You are in the line. We will text you when your table is ready.'
                    : 'You are in the line. The restaurant will call your name — no texts without a number.'}
                </Text>
              ) : null}
              <LiveStatus
                party={read.value}
                onLeave={async () => {
                  try {
                    await leaveWaitlist(partyId);
                    await reload();
                    return null;
                  } catch (caught) {
                    return describeError(caught);
                  }
                }}
              />
            </>
          )}
          <Link href={MY_BOOKINGS_PATH} asChild>
            <Button variant="ghost" size="sm" testID="to-my-bookings">
              Your bookings
            </Button>
          </Link>
        </ScrollView>
      )}
    </Screen>
  );
}
