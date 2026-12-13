/**
 * `jeiger://events/date-with?productId=…` — "Who is the date with?", the
 * product card's *Create Event ▸ Date Event* (PRD §7.1 steps 1–2, PRD §12 q450,
 * TASK-094j), the web's `DateInviteeDialog` twin.
 *
 * With `date_event.require_match` on (the default) an invitee added by address
 * is refused, so a Date Event from a card could not reach an invitee until the
 * draft named a match. This screen offers the viewer's active matches
 * (`dateInviteeMatches`) and opens the draft with the product **and** the
 * match; *Someone else* opens it with the product only, as before. With no
 * match to offer it does that at once, so a dater with no matches sees no
 * extra step. Whether this match may be dated stays the API's answer, asked
 * at the draft.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Button, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { createEventDraft, dateInvitees, type DateInvitee } from '@/lib/api/feed';

export default function DateWithScreen() {
  const theme = useTheme();
  // TASK-294: `variantId` is the combination chosen on the product screen.
  const { productId, variantId } = useLocalSearchParams<{
    productId?: string;
    variantId?: string;
  }>();
  const [invitees, setInvitees] = useState<readonly DateInvitee[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One draft per decision: a second press while the first is in flight does nothing.
  const sending = useRef(false);

  const open = useCallback(
    async (matchId: string | undefined): Promise<void> => {
      if (productId === undefined || sending.current) return;
      sending.current = true;
      setBusy(true);
      setFailure(null);
      try {
        const draft = await createEventDraft({
          fromProductId: productId,
          type: 'date',
          ...(matchId === undefined ? {} : { matchId }),
          ...(variantId === undefined ? {} : { variantId }),
        });
        router.replace({ pathname: '/events/new', params: { draftId: draft.id } });
      } catch (caught) {
        setFailure(describeError(caught));
      } finally {
        sending.current = false;
        setBusy(false);
      }
    },
    [productId, variantId],
  );

  useEffect(() => {
    let live = true;
    const offer = async (): Promise<void> => {
      const found = await dateInvitees().catch(() => [] as readonly DateInvitee[]);
      if (!live) return;
      if (found.length === 0) await open(undefined);
      else setInvitees(found);
    };
    void offer();
    return () => {
      live = false;
    };
  }, [open]);

  return (
    <Screen scroll insetBottom testID="date-with-screen">
      <ScreenHeader title="Who is the date with?" />
      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[3] }}>
        {failure !== null ? (
          <ErrorState message={failure} />
        ) : invitees === null ? (
          <Loading />
        ) : (
          <>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              Your matches can be invited straight away.
            </Text>
            {invitees.map((invitee) => (
              <Button
                key={invitee.matchId}
                variant="secondary"
                disabled={busy}
                onPress={() => void open(invitee.matchId)}
                testID={`date-with-${invitee.matchId}`}
              >
                {invitee.name === null ? 'With your match' : `With ${invitee.name}`}
              </Button>
            ))}
            <Button
              variant="ghost"
              disabled={busy}
              onPress={() => void open(undefined)}
              testID="date-with-someone-else"
            >
              Someone else
            </Button>
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              You will add them by name, email or phone.
            </Text>
          </>
        )}
      </View>
    </Screen>
  );
}
