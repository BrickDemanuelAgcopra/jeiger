/**
 * The pre-filled event draft a card's Create Event opens (`HOME-4`, PDD §7 step 5).
 *
 * ## This is the draft, not the event form
 *
 * `EventDraftSchema`'s own header is explicit: *"Not an `events` row. PDD §5.2's
 * `events` table and the whole §8.1 state machine are P43's; a `Draft`-state row
 * written by the feed would be a state P43 has to inherit without having
 * designed it."* So the feed creates a small draft row, and P43 converts one
 * into an event and its themes when the form is submitted — which is the point
 * at which `EVT-2`'s validation runs.
 *
 * The full form — title, date, capacity, cost-share scheme, participants — is
 * P52's on the web and P56's here. What this screen does is show the draft the
 * card produced and say what carried over, so the `HOME-4` journey is complete
 * and visible rather than ending at a spinner. Recorded in PRD §12.
 *
 * ## What carried over, and why the phone did not choose it
 *
 * The venue, the theme product, the category and the currency are all on the
 * draft because the *server* decided them: whether the product's business is
 * venue-capable, which category the theme narrows the picker to, and which
 * currency a cost share is expressed in. A client that assembled a draft would
 * produce a different one from the web app's for the same product.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { EventDraft } from '@jeiger/contracts';
import { Badge, Button, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { EventDraftSchema } from '@jeiger/contracts';

import { api } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';

export default function NewEventScreen() {
  const theme = useTheme();
  const { draftId } = useLocalSearchParams<{ draftId: string }>();
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async (): Promise<void> => {
    if (draftId === undefined) return;
    setError(null);

    try {
      setDraft(await api({ path: `/events/drafts/${draftId}` }, EventDraftSchema.loose()));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [draftId]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (error !== null) {
    return (
      <Screen testID="new-event-screen">
        <ScreenHeader title="New event" />
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (draft === null) {
    return (
      <Screen testID="new-event-screen">
        <ScreenHeader title="New event" />
        <Loading />
      </Screen>
    );
  }

  return (
    <Screen scroll insetBottom testID="new-event-screen">
      <ScreenHeader
        title={draft.type === 'date' ? 'New Date Event' : 'New Meetup Event'}
        subtitle="Started from a product"
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <Card testID="draft-summary">
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              Carried over from the product
            </Text>

            <Row label="Type" value={draft.type} />
            <Row label="Currency" value={draft.currency} />
            <Row
              label="Venue"
              value={
                draft.venueBusinessId === null
                  ? // Null means the product's business is not venue-capable —
                    // which is a listing setting, not a failure.
                    'Not offered by this business'
                  : 'The product’s business'
              }
            />
            <Row
              label="Themes"
              value={`${String(draft.themeProductIds.length)} product${
                draft.themeProductIds.length === 1 ? '' : 's'
              }`}
            />
          </View>
        </Card>

        <Card variant="outline">
          <View style={{ gap: theme.space[2] }}>
            <Badge tone="warning" size="sm">
              Not finished here yet
            </Badge>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              The date, the guest list and the cost split are set on jeiger.app. Your draft is saved
              — open it there and it will be waiting.
            </Text>
          </View>
        </Card>

        <Button variant="secondary" fullWidth onPress={() => router.back()} testID="draft-back">
          Back
        </Button>
      </View>
    </Screen>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const theme = useTheme();

  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.space[3] }}>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundSubtle }}>{label}</Text>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{value}</Text>
    </View>
  );
}
