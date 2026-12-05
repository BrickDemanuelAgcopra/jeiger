/**
 * TASK-264 (`EVT-24`, PRD §12 q1486): the four panels the Create Event forms
 * added on the web, drawn on the phone's event screen in the web's English —
 * who can find it (a host's choice), a party's date poll, a going guest's
 * "Invite a friend", and a game's scores. The server decides who may do what
 * (`mayVote`, `mayPick`, `mayEnter`, `mayConfirm`); a refusal keeps the API's
 * sentence beside the panel and every field as typed.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import {
  Button,
  Checkbox,
  GlassSurface,
  Input,
  Radio,
  useTheme,
  type RadioOption,
} from '@jeiger/ui-native';
import type { DatePollView, EventVisibility, GameResultList } from '@jeiger/contracts';

import { describeError } from '@/lib/api/describe';
import * as extras from '@/lib/api/event-occasion-extras';
import { useIdempotencyKey } from '@/lib/api/idempotency';

/** Run one write; the panel shows the API's sentence on a refusal. */
function useWrite(onChanged: () => void): {
  readonly busy: boolean;
  readonly error: string | null;
  readonly run: (act: () => Promise<unknown>) => Promise<boolean>;
  readonly refuse: (sentence: string) => void;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (act: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        await act();
        onChanged();
        return true;
      } catch (caught) {
        setError(describeError(caught));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [onChanged],
  );
  return { busy, error, run, refuse: setError };
}

function Heading({ children }: { readonly children: string }): React.JSX.Element {
  const theme = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{ ...theme.type.title, color: theme.colors.foreground }}
    >
      {children}
    </Text>
  );
}

function Caption({ children, testID }: { readonly children: string; readonly testID?: string }) {
  const theme = useTheme();
  return (
    <Text testID={testID} style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
      {children}
    </Text>
  );
}

function Problem({ error }: { readonly error: string | null }): React.JSX.Element | null {
  const theme = useTheme();
  if (error === null) return null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={{ ...theme.type.bodySm, color: theme.colors.danger }}
    >
      {error}
    </Text>
  );
}

/* ------------------------------------------------------------- visibility */

export const VISIBILITY_OPTIONS: readonly RadioOption<EventVisibility>[] = [
  {
    value: 'public',
    label: 'Public',
    description: "Listed in search and on the group's page; anybody can open it.",
  },
  {
    value: 'unlisted',
    label: 'Unlisted',
    description: 'Not listed anywhere; anybody with the link can open it.',
  },
  {
    value: 'private',
    label: 'Private',
    description: 'Not listed, and only the people you invite can open it.',
  },
];

export function VisibilityPanel({
  eventId,
  saved,
  onChanged,
}: {
  readonly eventId: string;
  readonly saved: EventVisibility;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const [value, setValue] = useState<EventVisibility>(saved);
  const write = useWrite(onChanged);
  return (
    <GlassSurface testID="event-visibility">
      <View style={{ gap: theme.space[3] }}>
        <Heading>Who can find it</Heading>
        <Radio
          label="Who can find it"
          options={VISIBILITY_OPTIONS}
          value={value}
          onChange={setValue}
          testID="event-visibility-choice"
        />
        <Problem error={write.error} />
        <Button
          size="sm"
          variant="secondary"
          disabled={value === saved}
          loading={write.busy}
          onPress={() => void write.run(async () => extras.setVisibility(eventId, value))}
          testID="event-visibility-save"
        >
          Save who can find it
        </Button>
      </View>
    </GlassSurface>
  );
}

/* -------------------------------------------------------------- date poll */

export function DatePollCard({
  poll,
  timeZone,
  onChanged,
}: {
  readonly poll: DatePollView;
  readonly timeZone: string;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const [ticked, setTicked] = useState<ReadonlySet<number>>(
    () => new Set(poll.options.flatMap((option, index) => (option.mine ? [index] : []))),
  );
  const write = useWrite(onChanged);
  const when = (iso: string): string =>
    new Date(iso).toLocaleString('en-GB', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone,
    });
  const toggle = (index: number, on: boolean): void => {
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(index);
      else next.delete(index);
      return next;
    });
  };
  return (
    <GlassSurface testID="date-poll">
      <View style={{ gap: theme.space[3] }}>
        <Heading>Which date works?</Heading>
        {poll.picked === null ? (
          <Caption>Tick every date you can make. The host picks one.</Caption>
        ) : null}
        {poll.options.map((option, index) => {
          const votes = `${String(option.votes)} can make it`;
          const picked = poll.picked === index ? ' · The host picked this date.' : '';
          return (
            <View key={option.startsAt} style={{ gap: theme.space[1] }}>
              {poll.mayVote ? (
                <Checkbox
                  label={when(option.startsAt)}
                  description={`${votes}${picked}`}
                  checked={ticked.has(index)}
                  onChange={(on) => toggle(index, on)}
                  testID={`date-poll-option-${String(index)}`}
                />
              ) : (
                <>
                  <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                    {when(option.startsAt)}
                  </Text>
                  <Caption>{`${votes}${picked}`}</Caption>
                </>
              )}
              {poll.mayPick ? (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={write.busy}
                  onPress={() =>
                    void write.run(async () => extras.pickDatePoll(poll.eventId, index))
                  }
                  testID={`date-poll-pick-${String(index)}`}
                >
                  Pick this date
                </Button>
              ) : null}
            </View>
          );
        })}
        <Problem error={write.error} />
        {poll.mayVote ? (
          <Button
            size="sm"
            variant="secondary"
            loading={write.busy}
            onPress={() =>
              void write.run(async () =>
                extras.voteDatePoll(
                  poll.eventId,
                  poll.options.flatMap((_option, index) => (ticked.has(index) ? [index] : [])),
                ),
              )
            }
            testID="date-poll-save"
          >
            Save my dates
          </Button>
        ) : null}
      </View>
    </GlassSurface>
  );
}

/* ------------------------------------------------------- invite a friend */

export function GuestInviteCard({
  eventId,
  cap,
}: {
  readonly eventId: string;
  readonly cap: number;
}): React.JSX.Element {
  const theme = useTheme();
  const keyFor = useIdempotencyKey();
  const [round, setRound] = useState(0);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const write = useWrite(() => undefined);
  const send = async (): Promise<void> => {
    setSent(false);
    let problem: string | null = null;
    const ok = await write.run(async () => {
      const result = await extras.inviteFriend(
        eventId,
        { name: name.trim(), email: email.trim() },
        keyFor(`guest-invite:${String(round)}`),
      );
      // A row refused on the API's second check comes back as a problem, not a 4xx.
      problem = result.problems[0]?.message ?? null;
    });
    if (problem !== null) {
      write.refuse(problem);
    } else if (ok) {
      // A new decision gets a new key; the fields clear for the next friend.
      setRound((current) => current + 1);
      setName('');
      setEmail('');
      setSent(true);
    }
  };
  return (
    <GlassSurface testID="guest-invite">
      <View style={{ gap: theme.space[3] }}>
        <Heading>Invite a friend</Heading>
        <Caption>{`The host lets guests bring friends: you can invite up to ${String(cap)}.`}</Caption>
        <Input
          label="Their name"
          value={name}
          onChangeText={setName}
          autoCapitalize="words"
          testID="guest-invite-name"
        />
        <Input
          label="Their email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          keyboardType="email-address"
          testID="guest-invite-email"
        />
        <Problem error={write.error} />
        {sent ? <Caption testID="guest-invite-sent">Invitation sent.</Caption> : null}
        <Button
          size="sm"
          variant="secondary"
          disabled={name.trim() === '' || email.trim() === ''}
          loading={write.busy}
          onPress={() => void send()}
          testID="guest-invite-send"
        >
          Send the invitation
        </Button>
      </View>
    </GlassSurface>
  );
}

/* ----------------------------------------------------------------- scores */

const playerName = (name: string | null): string => name ?? 'The host';

/** Tick or untick one player on a side. */
const flip =
  (set: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void, id: string) =>
  (on: boolean): void => {
    set((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

const whole = (text: string): number => (/^\d+$/u.test(text.trim()) ? Number(text.trim()) : -1);

export function GameScoresCard({
  eventId,
  results,
  competitive,
  onChanged,
}: {
  readonly eventId: string;
  readonly results: GameResultList;
  readonly competitive: boolean;
  readonly onChanged: () => void;
}): React.JSX.Element | null {
  const theme = useTheme();
  const nextRound = Math.max(0, ...results.items.map((item) => item.round)) + 1;
  const [sideA, setSideA] = useState('');
  const [sideB, setSideB] = useState('');
  const [scoreA, setScoreA] = useState('');
  const [scoreB, setScoreB] = useState('');
  const [usersA, setUsersA] = useState<ReadonlySet<string>>(new Set());
  const [usersB, setUsersB] = useState<ReadonlySet<string>>(new Set());
  const write = useWrite(onChanged);
  if (results.items.length === 0 && !results.mayEnter) return null;

  const save = async (): Promise<void> => {
    const ok = await write.run(async () =>
      extras.enterGameResult(eventId, {
        round: nextRound,
        sides: [
          { label: sideA.trim(), userIds: [...usersA] },
          { label: sideB.trim(), userIds: [...usersB] },
        ],
        score: [whole(scoreA), whole(scoreB)],
      }),
    );
    if (ok) {
      setScoreA('');
      setScoreB('');
    }
  };

  return (
    <GlassSurface testID="game-results">
      <View style={{ gap: theme.space[3] }}>
        <Heading>Scores</Heading>
        <Caption>
          {competitive
            ? "A competitive game: once somebody else confirms a score, it counts toward each player's rating."
            : "A friendly game: scores are for fun and move nobody's rating."}
        </Caption>
        {results.items.length === 0 ? <Caption>No scores yet.</Caption> : null}
        {results.items.map((item) => (
          <View key={item.id} style={{ gap: theme.space[1] }} testID={`game-result-${item.id}`}>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
              {`Round ${String(item.round)}: ${item.sides[0].label} ${String(item.score[0])} – ${String(item.score[1])} ${item.sides[1].label}`}
            </Text>
            <Caption>
              {item.confirmedAt === null ? 'Waiting for confirmation' : 'Confirmed'}
            </Caption>
            {item.mayConfirm ? (
              <Button
                size="sm"
                variant="secondary"
                loading={write.busy}
                onPress={() =>
                  void write.run(async () => extras.confirmGameResult(eventId, item.id))
                }
                testID={`game-result-confirm-${item.id}`}
              >
                Confirm
              </Button>
            ) : null}
          </View>
        ))}
        {results.mayEnter ? (
          <View style={{ gap: theme.space[2] }} testID="game-result-enter">
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
              {`Enter a score · Round ${String(nextRound)}`}
            </Text>
            <Input label="Side A" value={sideA} onChangeText={setSideA} testID="game-side-a" />
            <Input
              label="Score"
              value={scoreA}
              onChangeText={setScoreA}
              keyboardType="number-pad"
              testID="game-score-a"
            />
            <Input label="Side B" value={sideB} onChangeText={setSideB} testID="game-side-b" />
            <Input
              label="Score"
              value={scoreB}
              onChangeText={setScoreB}
              keyboardType="number-pad"
              testID="game-score-b"
            />
            {competitive && results.players.length > 0 ? (
              <>
                <Caption>Who played for Side A</Caption>
                {results.players.map((player) => (
                  <Checkbox
                    key={`a-${player.userId}`}
                    label={playerName(player.name)}
                    checked={usersA.has(player.userId)}
                    onChange={flip(setUsersA, player.userId)}
                  />
                ))}
                <Caption>Who played for Side B</Caption>
                {results.players.map((player) => (
                  <Checkbox
                    key={`b-${player.userId}`}
                    label={playerName(player.name)}
                    checked={usersB.has(player.userId)}
                    onChange={flip(setUsersB, player.userId)}
                  />
                ))}
              </>
            ) : null}
            <Problem error={write.error} />
            <Button
              size="sm"
              loading={write.busy}
              onPress={() => void save()}
              testID="game-result-save"
            >
              Save the score
            </Button>
          </View>
        ) : (
          <Problem error={write.error} />
        )}
      </View>
    </GlassSurface>
  );
}
