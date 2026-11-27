/**
 * A player's matches waiting for a score, entered on the phone and queued
 * until they reach the API (TASK-248 · `TRN-6`, `TRN-7`; PRD §12 q1402).
 *
 * Read once the draw is locked and somebody is signed in: the viewer's own
 * matches (`GET …/matches`) whose `viewer.canReport` is true. A score is typed
 * game by game and **saved to the queue first** (`lib/tournament-offline.ts`),
 * then sent with every other queued score; with no connection the queue stays
 * on the phone and **Send saved scores** tries again. Each answer is said:
 * sent (the other side confirms), the same score already there, a different
 * one recorded first (kept for the organizer, never overwritten), or refused
 * with the API's reason.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type {
  TournamentMatchDetailView,
  TournamentOfflineScoreItem,
  TournamentOfflineScoreResult,
} from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { NetworkError } from '@/lib/api/client';
import { isRefused } from '@/lib/api/refusal';
import { myMatches, replayOfflineScores } from '@/lib/api/tournaments';
import { fill, tournamentProblemOf, type TournamentCopy } from '@/lib/tournament-copy';
import {
  afterReplay,
  enqueue,
  gamesOf,
  loadQueue,
  queuedItemOf,
  saveQueue,
} from '@/lib/tournament-offline';

/** The game rows a score form draws, by a key that never moves: enough for best of three. */
const GAME_ROWS = ['game-1', 'game-2', 'game-3'] as const;

interface OfflineScoresProps {
  readonly tournamentId: string;
  /**
   * TASK-248a (q1423): drawn on a division card, only that division's matches
   * take a score here; the queue stays the tournament's (one per phone).
   */
  readonly divisionId?: string;
  readonly copy: TournamentCopy;
  /** The instant a score is stamped with (the screen's clock). */
  readonly now: () => Date;
}

function sentenceOf(result: TournamentOfflineScoreResult, copy: TournamentCopy): string {
  if (result.status === 'refused') {
    return fill(copy.offlineResult.refused, {
      reason: tournamentProblemOf({ code: result.error ?? '', message: '' }, copy),
    });
  }
  return copy.offlineResult[result.status];
}

export function OfflineScores({
  tournamentId,
  divisionId,
  copy,
  now,
}: OfflineScoresProps): React.JSX.Element {
  const theme = useTheme();
  const [matches, setMatches] = useState<readonly TournamentMatchDetailView[]>([]);
  const [queue, setQueue] = useState<readonly TournamentOfflineScoreItem[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [read, stored] = await Promise.all([
        // Wrapped, so a read that throws before it is a promise is still "nothing to show".
        (async () => myMatches(tournamentId))().catch(() => null),
        loadQueue(tournamentId),
      ]);
      if (!live) return;
      setQueue(stored);
      if (read !== null && !isRefused(read)) setMatches(read);
    })();
    return () => {
      live = false;
    };
  }, [tournamentId]);

  /** Sends `pending` and keeps whatever did not reach the API. */
  const send = useCallback(
    async (pending: readonly TournamentOfflineScoreItem[]): Promise<void> => {
      if (pending.length === 0) return;
      setBusy(true);
      try {
        const answer = await replayOfflineScores(tournamentId, pending);
        // TASK-248a: re-read the stored queue — another division card may have queued meanwhile.
        const left = afterReplay(await loadQueue(tournamentId), answer);
        await saveQueue(tournamentId, left);
        setQueue(left);
        setSaid(answer.results.map((result) => sentenceOf(result, copy)).join(' '));
        const answered = new Set(
          answer.results.flatMap((result) => (result.match === null ? [] : [result.match.id])),
        );
        setMatches((current) =>
          current.map((match) => {
            const fresh = answer.results.find((result) => result.match?.id === match.id)?.match;
            return answered.has(match.id) && fresh !== undefined && fresh !== null ? fresh : match;
          }),
        );
      } catch (error) {
        setSaid(
          error instanceof NetworkError
            ? copy.offlineResult.offline
            : error instanceof Error && error.message.length > 0
              ? error.message
              : copy.unknownProblem,
        );
      } finally {
        setBusy(false);
      }
    },
    [tournamentId, copy],
  );

  const save = useCallback(
    async (match: TournamentMatchDetailView, boxes: readonly { a: string; b: string }[]) => {
      const games = gamesOf(boxes);
      const item = games === null ? null : queuedItemOf(match, games, now());
      if (item === null) {
        setSaid(copy.offlineInvalid);
        return;
      }
      // TASK-248a: onto the queue as stored, which another division card may have changed.
      const next = enqueue(await loadQueue(tournamentId), item);
      if (next === null) {
        setSaid(copy.offlineFull);
        return;
      }
      await saveQueue(tournamentId, next);
      setQueue(next);
      await send(next);
    },
    [tournamentId, copy, now, send],
  );

  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const waiting = matches.filter(
    (match) =>
      match.viewer.canReport && (divisionId === undefined || match.divisionId === divisionId),
  );
  return (
    <View
      style={{ gap: theme.space[2] }}
      testID={divisionId === undefined ? 'offline-scores' : `offline-scores-${divisionId}`}
    >
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foreground }}
      >
        {copy.offlineHeading}
      </Text>
      <Text style={caption}>{copy.offlineScoresNote}</Text>
      {waiting.length === 0 ? <Text style={caption}>{copy.offlineNone}</Text> : null}
      {waiting.map((match) => (
        <ScoreForm key={match.id} match={match} copy={copy} busy={busy} onSave={save} />
      ))}
      {queue.length === 0 ? null : (
        <View style={{ gap: theme.space[1] }}>
          <Text style={caption} testID="offline-queued">
            {fill(copy.offlineQueued, { n: queue.length })}
          </Text>
          <Button
            size="sm"
            loading={busy}
            disabled={busy}
            onPress={() => void send(queue)}
            testID="offline-send"
          >
            {copy.offlineSend}
          </Button>
        </View>
      )}
      {said === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
          testID="offline-said"
        >
          {said}
        </Text>
      )}
    </View>
  );
}

/** A side's name: its entry, and (TASK-248a, q1420) a rotating-partner game's partner too. */
function sideLabel(match: TournamentMatchDetailView, side: 'a' | 'b'): string {
  const first = (side === 'a' ? match.entryA : match.entryB)?.displayName ?? '–';
  const partner = match.partners?.[side].displayName;
  return partner === undefined ? first : `${first} & ${partner}`;
}

function ScoreForm({
  match,
  copy,
  busy,
  onSave,
}: {
  readonly match: TournamentMatchDetailView;
  readonly copy: TournamentCopy;
  readonly busy: boolean;
  readonly onSave: (
    match: TournamentMatchDetailView,
    boxes: readonly { a: string; b: string }[],
  ) => Promise<void>;
}): React.JSX.Element {
  const theme = useTheme();
  const [boxes, setBoxes] = useState(() => GAME_ROWS.map(() => ({ a: '', b: '' })));
  const setBox = (index: number, side: 'a' | 'b', value: string): void => {
    setBoxes((current) =>
      current.map((box, at) => (at === index ? { ...box, [side]: value } : box)),
    );
  };
  const testID = `offline-${match.id}`;
  return (
    <View style={{ gap: theme.space[1] }} testID={testID}>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
        {`${sideLabel(match, 'a')} · ${sideLabel(match, 'b')}`}
      </Text>
      {GAME_ROWS.map((row, index) => {
        const box = boxes[index] ?? { a: '', b: '' };
        return (
          <View key={row} style={{ flexDirection: 'row', gap: theme.space[2] }}>
            <View style={{ width: 96 }}>
              <Input
                label={`${fill(copy.offlineGame, { n: index + 1 })} · ${match.entryA?.displayName ?? ''}`}
                value={box.a}
                onChangeText={(value) => setBox(index, 'a', value)}
                keyboardType="number-pad"
                testID={`${testID}-a-${String(index)}`}
              />
            </View>
            <View style={{ width: 96 }}>
              <Input
                label={`${fill(copy.offlineGame, { n: index + 1 })} · ${match.entryB?.displayName ?? ''}`}
                value={box.b}
                onChangeText={(value) => setBox(index, 'b', value)}
                keyboardType="number-pad"
                testID={`${testID}-b-${String(index)}`}
              />
            </View>
          </View>
        );
      })}
      <Button
        size="sm"
        disabled={busy}
        onPress={() => void onSave(match, boxes)}
        testID={`${testID}-save`}
      >
        {copy.offlineSave}
      </Button>
    </View>
  );
}
