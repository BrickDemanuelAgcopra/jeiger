/**
 * `jeiger://biz/:slug/waitlist` — join a restaurant's line (P94e · TASK-094e ·
 * `RST-1`, feature map §22 row 2 "Consumer"; the web's `/biz/:slug/waitlist`).
 *
 * The public summary first (open? how many waiting? roughly how long — the
 * heuristic, never a model call per view, q539), then the join form. A phone
 * number is optional and its absence is a real choice: without one there are
 * no texts and the restaurant calls the name across the room, and the answer
 * says which of the two will happen. A joined party is sent to its live status
 * (`/waitlist/:id`, the path the seeded copy links to); `statusToken` is only
 * ever answered for a party with **no** account, so no bearer link is minted
 * here and none is put on screen.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Link, router, useLocalSearchParams, type Href } from 'expo-router';
import { waitlistPartyPath, type WaitlistSummary } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { PartyStepper } from '@/components/restaurant/parts';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { fieldErrorsOf } from '@/lib/api/describe';
import { business } from '@/lib/api/discovery';
import { isRefused, refusalOf } from '@/lib/api/refusal';
import { joinWaitlist, waitlistSummary } from '@/lib/api/restaurant';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { reservePath } from '@/lib/restaurant-routes';

export default function JoinWaitlistScreen() {
  const theme = useTheme();
  const { slug } = useLocalSearchParams<{ slug: string }>();

  const load = useCallback(async () => {
    const listing = await business(slug);
    return { slug: listing.slug, summary: await waitlistSummary(listing.id) };
  }, [slug]);
  const read = useDatingRead(load);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  if (read.value === undefined) {
    return (
      <Screen testID="join-waitlist-screen">
        <ScreenHeader title="Join the waitlist" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { summary } = read.value;
  if (summary === null || isRefused(summary)) {
    return (
      <Screen testID="join-waitlist-screen">
        <ScreenHeader title="Join the waitlist" />
        <Text style={{ ...caption, padding: theme.space[4] }} testID="waitlist-unavailable">
          {isRefused(summary)
            ? summary.message
            : 'This place does not run a waitlist through JEIGER.'}
        </Text>
      </Screen>
    );
  }

  return (
    <Screen testID="join-waitlist-screen">
      <ScreenHeader title={`Join the waitlist at ${summary.businessName}`} />
      <ScrollView
        contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={theme.type.body} testID="waitlist-now">
          {waitingNow(summary)}
        </Text>
        {summary.open ? (
          <JoinForm businessId={summary.businessId} maxPartySize={summary.maxPartySize} />
        ) : (
          <View style={{ gap: theme.space[2] }}>
            <Text style={theme.type.body} testID="waitlist-closed">
              The waitlist is closed just now.
            </Text>
            <Link href={reservePath(read.value.slug)} asChild>
              <Button variant="secondary" testID="waitlist-to-reserve">
                Book a table instead
              </Button>
            </Link>
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

function waitingNow(summary: WaitlistSummary): string {
  const count = summary.partiesWaiting;
  const who =
    count === 0
      ? 'Nobody is waiting'
      : `${String(count)} ${count === 1 ? 'party' : 'parties'} waiting`;
  const minutes = summary.estimatedWaitMinutes;
  return minutes === null || minutes === 0 ? `${who}.` : `${who}, roughly ${String(minutes)} min.`;
}

function JoinForm({
  businessId,
  maxPartySize,
}: {
  readonly businessId: string;
  readonly maxPartySize: number;
}): React.JSX.Element {
  const theme = useTheme();
  const [guestName, setGuestName] = useState('');
  const [partySize, setPartySize] = useState(Math.min(2, Math.max(1, maxPartySize)));
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});

  const join = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      const joined = await joinWaitlist(businessId, {
        partySize,
        guestName: guestName.trim(),
        phone: phone.trim().length === 0 ? null : phone.trim(),
        note: note.trim().length === 0 ? null : note.trim(),
        // P97b's structured requests are the kiosk's; the phone sends the guest's words.
        requests: [],
      });
      const texts = phone.trim().length === 0 ? 'call' : 'text';
      router.replace(`${waitlistPartyPath(joined.party.id)}?joined=${texts}` as Href);
    } catch (caught) {
      setProblem(refusalOf(caught, 'You could not be added to the line.').message);
      setErrors(fieldErrorsOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[3] }} testID="join-form">
      <Input
        label="Your name"
        value={guestName}
        onChangeText={setGuestName}
        autoComplete="name"
        {...(errors['guestName'] === undefined ? {} : { error: errors['guestName'] })}
        testID="join-name"
      />
      <PartyStepper
        value={partySize}
        min={1}
        max={maxPartySize}
        onChange={setPartySize}
        testID="join-party"
      />
      {errors['partySize'] === undefined ? null : (
        <Text style={{ color: theme.colors.danger }}>{errors['partySize']}</Text>
      )}
      <Input
        label="Mobile number"
        hint="With a number we text you when your table is ready. Without one, the restaurant will call your name."
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        autoComplete="tel"
        mono
        {...(errors['phone'] === undefined ? {} : { error: errors['phone'] })}
        testID="join-phone"
      />
      <Input
        label="Anything the restaurant should know"
        value={note}
        onChangeText={setNote}
        {...(errors['note'] === undefined ? {} : { error: errors['note'] })}
        testID="join-note"
      />
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.danger }}
          testID="join-problem"
        >
          {problem}
        </Text>
      )}
      <Button loading={busy} onPress={() => void join()} testID="join-submit">
        Join the line
      </Button>
    </View>
  );
}
