/**
 * The deck — one person at a time, in the engine's order (`DATE-1`, P73).
 *
 * ## A local queue over the candidate pages
 *
 * `GET /me/dating/candidates` answers ids (P65) in a stable daily order with a
 * cursor. The screen keeps that page as a queue, hydrates the top card and the
 * one behind it (`personCards`), and drops the top once the API has taken the
 * swipe; an empty queue with a cursor reads the next page. Re-reading on focus
 * starts from the first page again, which is right: the engine already
 * excludes everyone swiped.
 *
 * ## Every action is the API's answer
 *
 * Like and pass go through the gesture *or* the buttons (`SwipeCard`), and both
 * wait for `POST /me/dating/swipes`. A like refused on the quota brings the
 * card back and says when likes return (`resetsAt`); `mutual: true` is "It's a
 * match" (the match itself is made by `MatchCreatedListener` a moment later,
 * so the Matches screen re-reads on focus). SuperSwipe and Note spend a wallet
 * credit and say so; Backtrack is drawn from `DatingSwipeStatus.backtrack` —
 * a button, a disabled button with the reason, or the upgrade notice.
 *
 * ## The Bee pilot's two arms are drawn here
 *
 * `GET /me/dating/bee` (TASK-105e · `DATE-7`) answers whether this person is
 * offered Bee — the `bee` arm of the `bee_pilot` experiment inside the
 * pilot's invite list and countries — and records their exposure to whichever
 * arm they are in, because this screen is where both arms render: the deck
 * alone (`swipe`) or Bee's invitation above it (`bee`, PRD §12 q1089). Bee is
 * an extra here: its failure leaves the invitation out, never the deck.
 *
 * ## The GPS fix
 *
 * Opening the deck is when the phone reports its one fix for spoof detection
 * (`location-report.ts`, PRD §12 q418/q439).
 */

import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import {
  creditsOf,
  type DatingCandidate,
  type DatingSpotlightStatus,
  type DatingSwipeStatus,
  type SwipeAction,
  type WalletView,
} from '@jeiger/contracts';
import { Button, Icon, Input, useTheme } from '@jeiger/ui-native';

import { BeeInvite } from '@/components/dating/BeeInvite';
import { BuyMore, Notice, RefusedSection, UpgradeNotice } from '@/components/dating/parts';
import { PersonCardView } from '@/components/dating/PersonCardView';
import { SwipeCard } from '@/components/dating/SwipeCard';
import { useDatingOutcome } from '@/components/dating/outcome';
import { ErrorState, Loading } from '@/components/Screen';
import {
  backtrack,
  candidates,
  isRefused,
  personCards,
  refusalOf,
  sendNote,
  spotlight,
  startSpotlight,
  superSwipe,
  swipe,
  swipeStatus,
  wallet,
  type PersonCard,
  type Refused,
} from '@/lib/api/dating';
import { beeHome } from '@/lib/api/bee';
import { reportLocationFix } from '@/lib/api/location';
import { creditsSentence, likesSentence } from '@/lib/dating/copy';
import { deviceLocation } from '@/lib/dating/device-location';
import { reportFixOnce } from '@/lib/dating/location-report';
import { useDatingRead } from '@/lib/dating/use-dating-read';

interface DeckState {
  readonly page:
    | { items: readonly DatingCandidate[]; nextCursor: string | null; reason: string | null }
    | Refused
    | null;
  readonly status: DatingSwipeStatus | null;
  readonly wallet: WalletView | null;
  readonly spotlight: DatingSpotlightStatus | null;
  /** Whether Bee invites this person, and whether their questionnaire is complete. */
  readonly bee: { readonly complete: boolean } | null;
}

function orNull<T>(value: T | Refused | null): T | null {
  return value === null || isRefused(value) ? null : value;
}

async function readDeck(): Promise<DeckState> {
  const [page, status, walletView, spot, bee] = await Promise.all([
    candidates(),
    swipeStatus(),
    wallet(),
    spotlight(),
    beeHome().catch(() => null),
  ]);
  const offered = orNull(bee);
  return {
    page,
    status: orNull(status),
    wallet: orNull(walletView),
    spotlight: orNull(spot),
    bee: offered?.offered === true ? { complete: offered.complete } : null,
  };
}

export default function DeckScreen() {
  const theme = useTheme();
  const { show } = useDatingOutcome();
  const read = useDatingRead(readDeck);

  const [queue, setQueue] = useState<readonly DatingCandidate[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cards, setCards] = useState<ReadonlyMap<string, PersonCard>>(new Map());
  const [busy, setBusy] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');

  // Report the session's one fix. Fire and forget: nothing here depends on it.
  useEffect(() => {
    void reportFixOnce(deviceLocation, reportLocationFix);
  }, []);

  // A fresh read replaces the queue.
  useEffect(() => {
    const page = read.value?.page;
    if (page === undefined || page === null || isRefused(page)) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the queue is derived from each read
    setQueue(page.items);
    setCursor(page.nextCursor);
  }, [read.value]);

  // Hydrate the top card and the one behind it; drawn when both are known.
  useEffect(() => {
    const wanted = queue.slice(0, 2).filter((entry) => !cards.has(entry.userId));
    if (wanted.length === 0) return;
    let cancelled = false;
    const hydrate = async (): Promise<void> => {
      const found = await personCards(wanted);
      if (cancelled) return;
      setCards((previous) => {
        const next = new Map(previous);
        for (const card of found) next.set(card.userId, card);
        // Somebody whose profile would not resolve is skipped, not drawn blank.
        return next;
      });
      const missing = wanted.filter((entry) => !found.some((card) => card.userId === entry.userId));
      if (missing.length > 0) {
        setQueue((previous) => previous.filter((entry) => !missing.includes(entry)));
      }
    };
    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [queue, cards]);

  // An empty queue with a cursor reads the next page.
  useEffect(() => {
    if (queue.length > 0 || cursor === null) return;
    let cancelled = false;
    const more = async (): Promise<void> => {
      const page = await candidates(cursor);
      if (cancelled || page === null || isRefused(page)) return;
      setQueue(page.items);
      setCursor(page.nextCursor);
    };
    void more();
    return () => {
      cancelled = true;
    };
  }, [queue, cursor]);

  const top = queue[0];
  const card = top === undefined ? undefined : cards.get(top.userId);
  const name = card?.name ?? 'Someone';

  const advance = useCallback(() => {
    setQueue((previous) => previous.slice(1));
    setNoteOpen(false);
    setNote('');
  }, []);

  const onSwipe = useCallback(
    async (action: SwipeAction): Promise<boolean> => {
      if (top === undefined) return false;
      setBusy(true);
      try {
        const result = await swipe(top.userId, action);
        show(
          result.mutual
            ? { kind: 'match', name }
            : action === 'like'
              ? { kind: 'liked', name }
              : { kind: 'passed', name },
        );
        advance();
        void read.reload();
        return true;
      } catch (caught) {
        const refusal = refusalOf(caught, 'That could not be sent.');
        show({
          kind: 'refused',
          message:
            refusal.resetsAt === undefined
              ? refusal.message
              : `${refusal.message} Likes come back ${new Date(refusal.resetsAt).toLocaleString()}.`,
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [top, name, show, advance, read],
  );

  const signal = async (kind: 'superswipe' | 'note'): Promise<void> => {
    if (top === undefined) return;
    setBusy(true);
    try {
      const result =
        kind === 'superswipe' ? await superSwipe(top.userId) : await sendNote(top.userId, note);
      show(result.mutual ? { kind: 'match', name } : { kind: 'liked', name });
      advance();
      void read.reload();
    } catch (caught) {
      show({ kind: 'refused', message: refusalOf(caught, 'That could not be sent.').message });
    } finally {
      setBusy(false);
    }
  };

  const undo = async (): Promise<void> => {
    setBusy(true);
    try {
      await backtrack();
      show({ kind: 'backtracked' });
      await read.reload();
    } catch (caught) {
      show({ kind: 'refused', message: refusalOf(caught, 'Nothing could be undone.').message });
    } finally {
      setBusy(false);
    }
  };

  const spotlightNow = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await startSpotlight();
      show({
        kind: 'info',
        message: `You are in the Spotlight until ${new Date(result.endsAt).toLocaleString()}.`,
      });
      await read.reload();
    } catch (caught) {
      show({
        kind: 'refused',
        message: refusalOf(caught, 'Spotlight could not be started.').message,
      });
    } finally {
      setBusy(false);
    }
  };

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }

  const { page, status } = read.value;
  const beeInvite =
    read.value.bee === null ? null : <BeeInvite complete={read.value.bee.complete} />;
  if (page === null || isRefused(page)) {
    return (
      <View style={{ padding: theme.space[4], gap: theme.space[4] }}>
        {beeInvite}
        {page === null ? (
          <Notice testID="deck-unavailable">People cannot be shown right now.</Notice>
        ) : (
          <RefusedSection refused={page} feature="People" />
        )}
      </View>
    );
  }

  const credits = {
    superswipe: creditsOf(read.value.wallet, 'superswipe'),
    note: creditsOf(read.value.wallet, 'note'),
    spotlight: creditsOf(read.value.wallet, 'spotlight'),
  };
  const back = status?.backtrack ?? null;
  const spot = read.value.spotlight;

  return (
    <ScrollView
      contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}
      testID="dating-deck"
    >
      {beeInvite}

      {status === null ? null : (
        <Text
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          testID="like-quota"
        >
          {likesSentence(status.likes)}
        </Text>
      )}

      {page.reason === 'no_location' ? (
        <Notice testID="deck-no-location">
          Set your home location on your profile to see people near you.
        </Notice>
      ) : top === undefined ? (
        <Notice testID="deck-empty">
          You've seen everyone for now. Try widening your filters.
        </Notice>
      ) : card === undefined ? (
        <Loading testID="deck-card-loading" />
      ) : (
        <View style={{ gap: theme.space[3] }}>
          <SwipeCard key={card.userId} onSwipe={onSwipe} busy={busy}>
            <PersonCardView person={card} />
          </SwipeCard>

          <View
            style={{ flexDirection: 'row', justifyContent: 'center', gap: theme.space[3] }}
            testID="deck-actions"
          >
            <Button
              variant="outline"
              disabled={busy}
              iconLeft={<Icon name="x" />}
              onPress={() => void onSwipe('pass')}
              accessibilityLabel={`Pass on ${name}`}
              testID="deck-pass"
            >
              Pass
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              iconLeft={<Icon name="heart" />}
              onPress={() => void onSwipe('like')}
              accessibilityLabel={`Like ${name}`}
              testID="deck-like"
            >
              Like
            </Button>
          </View>

          <View style={{ gap: theme.space[2] }}>
            <Button
              variant="uv"
              size="sm"
              disabled={busy || credits.superswipe === 0}
              iconLeft={<Icon name="star" />}
              onPress={() => void signal('superswipe')}
              accessibilityLabel={`SuperSwipe ${name}`}
              testID="deck-superswipe"
            >
              {`SuperSwipe · ${creditsSentence(credits.superswipe)}`}
            </Button>
            {credits.superswipe === 0 ? (
              <BuyMore what="SuperSwipes" kind="superswipe" onBought={() => void read.reload()} />
            ) : null}

            {noteOpen ? (
              <View style={{ gap: theme.space[2] }}>
                <Input
                  label="Your Note"
                  value={note}
                  onChangeText={setNote}
                  multiline
                  maxLength={1000}
                  testID="deck-note-input"
                />
                <Button
                  size="sm"
                  disabled={busy || note.trim().length === 0}
                  onPress={() => void signal('note')}
                  testID="deck-note-send"
                >
                  Send Note
                </Button>
              </View>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || credits.note === 0}
                iconLeft={<Icon name="send" />}
                onPress={() => setNoteOpen(true)}
                accessibilityLabel={`Send ${name} a Note`}
                testID="deck-note"
              >
                {`Note · ${creditsSentence(credits.note)}`}
              </Button>
            )}
            {credits.note === 0 ? (
              <BuyMore what="Notes" kind="note" onBought={() => void read.reload()} />
            ) : null}
          </View>
        </View>
      )}

      {queue.length > 1 ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          {queue.length === 2
            ? '1 more person after this one.'
            : `${String(queue.length - 1)} more people after this one.`}
        </Text>
      ) : null}

      {back === null ? null : back.allowed ? (
        <View style={{ gap: theme.space[1] }}>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || back.undoable === null}
            iconLeft={<Icon name="repeat" />}
            onPress={() => void undo()}
            testID="deck-backtrack"
          >
            Backtrack
          </Button>
          {back.undoable === null ? (
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              Backtrack undoes your last pass. There is none to undo.
            </Text>
          ) : null}
        </View>
      ) : (
        <UpgradeNotice feature="Backtrack" reason={back.reason} testID="backtrack-upgrade" />
      )}

      {spot === null || !spot.configured ? null : (
        <View style={{ gap: theme.space[2] }} testID="spotlight-panel">
          <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Spotlight</Text>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {spot.active && spot.endsAt !== null
              ? `You are in the Spotlight until ${new Date(spot.endsAt).toLocaleString()}.`
              : 'Be seen by more people for a while.'}
          </Text>
          <Button
            variant="uv"
            size="sm"
            disabled={busy || credits.spotlight === 0}
            iconLeft={<Icon name="sparkles" />}
            onPress={() => void spotlightNow()}
            testID="spotlight-start"
          >
            {`${spot.active ? 'Add another Spotlight' : 'Start Spotlight'} · ${creditsSentence(credits.spotlight)}`}
          </Button>
          {credits.spotlight === 0 ? (
            <BuyMore what="Spotlights" kind="spotlight" onBought={() => void read.reload()} />
          ) : null}
        </View>
      )}
    </ScrollView>
  );
}
