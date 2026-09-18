/**
 * The match a chat belongs to, above its messages (P73; the web's `match-chat-panel.tsx`).
 *
 * A `match` conversation's rules are the dating module's (P67): who writes
 * first, for how long, whether the chat is paused. The panel says them, shows
 * the other person's Opening Moves (an answer to one opens the chat for either,
 * the bypass), and offers Suggest a Date and Ask to verify. The composer's
 * lock is the screen's, read from the same `match.chat`.
 */

import { Text, View } from 'react-native';
import { firstMoveKey, timerRunning, type DatingMatch } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { useMatchActions } from '@/components/dating/MatchCard';
import { Countdown } from '@/components/dating/parts';
import type { PersonCard } from '@/lib/api/dating';
import { FIRST_MOVE_COPY } from '@/lib/dating/copy';

export function MatchChatPanel({
  match,
  person,
  awayLabel,
  suggestable,
}: {
  match: DatingMatch;
  person: PersonCard | null;
  awayLabel: string | null;
  suggestable: boolean;
}) {
  const theme = useTheme();
  const name = person?.name ?? 'your match';
  const actions = useMatchActions(match);
  const active = match.status === 'active';

  return (
    <View
      style={{
        gap: theme.space[2],
        marginHorizontal: theme.space[4],
        padding: theme.space[3],
        borderRadius: theme.radius.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
      accessibilityLabel={`Your match with ${name}`}
      testID="match-panel"
    >
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }} testID="first-move">
        {FIRST_MOVE_COPY[firstMoveKey(match)](name)}
      </Text>
      {timerRunning(match) ? <Countdown expiresAt={match.expiresAt} /> : null}
      {match.counterpartAway === null ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
          {awayLabel === null ? `${name} is away.` : `${name} is away: ${awayLabel}`}
        </Text>
      )}

      {person === null || person.openingMoves.length === 0 ? null : (
        <View style={{ gap: theme.space[1] }}>
          <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
            {`${name}'s Opening Moves`}
          </Text>
          {person.openingMoves.map((move) => (
            <Text
              key={move.prompt}
              style={{
                ...theme.type.bodySm,
                color: theme.colors.foreground,
                padding: theme.space[2],
                borderRadius: theme.radius.sm,
                backgroundColor: theme.colors.surfaceMuted,
              }}
            >
              {`${move.prompt} ${move.message}`}
            </Text>
          ))}
        </View>
      )}

      {active ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {suggestable ? (
            <Button
              size="sm"
              variant="uv"
              loading={actions.busy === 'suggest'}
              onPress={() => void actions.suggest()}
              testID="chat-suggest-date"
            >
              Suggest a Date
            </Button>
          ) : null}
          {person !== null && !person.verified ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={actions.asked}
              loading={actions.busy === 'verify'}
              onPress={() => void actions.askVerify()}
            >
              {actions.asked ? 'Verification requested' : 'Ask to verify'}
            </Button>
          ) : null}
        </View>
      ) : null}
      {actions.error === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
        >
          {actions.error}
        </Text>
      )}
    </View>
  );
}
