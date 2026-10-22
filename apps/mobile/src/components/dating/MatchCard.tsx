/**
 * One match, and everything a person can do about it (P73; the web's `match-card.tsx`).
 *
 * Every sentence is read off `DatingMatch`: the first-move key
 * (`firstMoveKey`), whether the timer is the thing to count down
 * (`timerRunning`), whether Extend and Rematch may be pressed (`extend.allowed`,
 * `rematch.allowed`, peeked by the API). A refusal that is the pipeline draws
 * the upgrade notice; a refusal that is the match's own table (`limit_reached`,
 * `not_expired`) simply leaves the control off, with a sentence where the web
 * has one.
 *
 * Suggest a Date is offered only where the `suggest_a_date` flag resolves on
 * for this viewer, and opens the Date Event form on the draft the API seeded
 * from the match (P69). Ask to verify is offered only when the other person is
 * not verified.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Image } from 'expo-image';
import { firstMoveKey, isPipelineStep, timerRunning, type DatingMatch } from '@jeiger/contracts';
import { Badge, Button, Input, Select, Sheet, useTheme } from '@jeiger/ui-native';

import { Countdown, UpgradeNotice } from '@/components/dating/parts';
import {
  askToVerify,
  extendMatch,
  refusalOf,
  rematch,
  suggestDate,
  unmatch,
  type PersonCard,
} from '@/lib/api/dating';
import { FIRST_MOVE_COPY, MATCH_STATUS_COPY } from '@/lib/dating/copy';

export interface MatchCardProps {
  readonly match: DatingMatch;
  readonly person: PersonCard | null;
  /** The Away status's label from `snooze_statuses`, or `null`. */
  readonly awayLabel: string | null;
  readonly reportReasons: readonly { readonly key: string; readonly label: string }[];
  readonly suggestable: boolean;
  /** Re-read the list after a write changed this match. */
  readonly onChanged: () => void;
}

/** "Open chat", "Suggest a Date" and the verification ask — shared with the chat panel. */
export function useMatchActions(match: DatingMatch) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);

  const run = async (name: string, act: () => Promise<void>, fallback: string) => {
    setBusy(name);
    setError(null);
    try {
      await act();
    } catch (caught) {
      setError(refusalOf(caught, fallback).message);
    } finally {
      setBusy(null);
    }
  };

  return {
    busy,
    error,
    asked,
    suggest: () =>
      run(
        'suggest',
        async () => {
          const draft = await suggestDate(match.id);
          router.push({ pathname: '/events/new', params: { draftId: draft.id } });
        },
        'A date could not be suggested.',
      ),
    askVerify: () =>
      run(
        'verify',
        async () => {
          await askToVerify(match.id);
          setAsked(true);
        },
        'That request could not be sent.',
      ),
    run,
  };
}

export function MatchCard({
  match,
  person,
  awayLabel,
  reportReasons,
  suggestable,
  onChanged,
}: MatchCardProps) {
  const theme = useTheme();
  const name = person?.name ?? 'your match';
  const actions = useMatchActions(match);
  const [unmatchOpen, setUnmatchOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [unmatched, setUnmatched] = useState<string | null>(null);
  const active = match.status === 'active';

  const doUnmatch = () =>
    actions.run(
      'unmatch',
      async () => {
        const result = await unmatch(
          match.id,
          reason === ''
            ? {}
            : { report: { reason, ...(note.trim() === '' ? {} : { note: note.trim() }) } },
        );
        setUnmatched(result.reported ? 'Unmatched and reported. Thank you.' : 'Unmatched.');
        setUnmatchOpen(false);
        onChanged();
      },
      'That could not be done.',
    );

  return (
    <View
      style={{
        gap: theme.space[3],
        padding: theme.space[4],
        borderRadius: theme.radius.card,
        borderWidth: 1,
        // Card-glass colours, in place for the label this row carries (TASK-117u4).
        borderColor: theme.colors.borderStrong,
        backgroundColor: theme.colors.glass,
      }}
      accessibilityLabel={person?.name ?? 'Someone'}
      testID={`match-card-${match.id}`}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}>
        {person?.photoUrl == null ? null : (
          <Image
            source={{ uri: person.photoUrl }}
            style={{
              width: theme.space[14],
              height: theme.space[14],
              borderRadius: theme.radius.pill,
            }}
            accessibilityIgnoresInvertColors
          />
        )}
        <Text style={{ ...theme.type.h3, color: theme.colors.foreground, flex: 1 }}>
          {person?.name ?? 'Someone'}
        </Text>
        <Badge size="sm">{MATCH_STATUS_COPY[match.status]}</Badge>
      </View>

      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }} testID="first-move">
        {FIRST_MOVE_COPY[firstMoveKey(match)](name)}
      </Text>
      {timerRunning(match) ? <Countdown expiresAt={match.expiresAt} /> : null}
      {active && match.pausedAt !== null ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          The timer is paused.
        </Text>
      ) : null}
      {match.counterpartAway === null ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }} testID="away">
          {awayLabel === null ? `${name} is away.` : `${name} is away: ${awayLabel}`}
          {match.counterpartAway.until === null
            ? ''
            : ` Back ${new Date(match.counterpartAway.until).toLocaleString()}.`}
        </Text>
      )}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        {match.conversationId === null ? null : (
          <Button
            size="sm"
            variant={match.chat.writable ? 'primary' : 'secondary'}
            onPress={() =>
              router.push({
                pathname: '/messages/[conversationId]',
                params: { conversationId: match.conversationId ?? '' },
              })
            }
            testID="match-open-chat"
          >
            Open chat
          </Button>
        )}
        {active && suggestable ? (
          <Button
            size="sm"
            variant="uv"
            loading={actions.busy === 'suggest'}
            onPress={() => void actions.suggest()}
            testID="match-suggest-date"
          >
            Suggest a Date
          </Button>
        ) : null}
        {active && match.extend.allowed ? (
          <Button
            size="sm"
            variant="outline"
            loading={actions.busy === 'extend'}
            onPress={() =>
              void actions.run(
                'extend',
                async () => {
                  await extendMatch(match.id);
                  onChanged();
                },
                'That match could not be extended.',
              )
            }
            testID="match-extend"
          >
            {`Extend by ${String(match.extend.hours)} h`}
          </Button>
        ) : null}
        {match.rematch.allowed ? (
          <Button
            size="sm"
            variant="outline"
            loading={actions.busy === 'rematch'}
            onPress={() =>
              void actions.run(
                'rematch',
                async () => {
                  await rematch(match.id);
                  onChanged();
                },
                'That match could not be reopened.',
              )
            }
            testID="match-rematch"
          >
            Rematch
          </Button>
        ) : null}
        {active && person !== null && !person.verified ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={actions.asked}
            loading={actions.busy === 'verify'}
            onPress={() => void actions.askVerify()}
            testID="match-ask-verify"
          >
            {actions.asked ? 'Verification requested' : 'Ask to verify'}
          </Button>
        ) : null}
      </View>

      {active && !match.extend.allowed && isPipelineStep(match.extend.reason) ? (
        <UpgradeNotice feature="Extend" reason={match.extend.reason} />
      ) : null}
      {active && match.extend.reason === 'limit_reached' ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          This match cannot be extended again.
        </Text>
      ) : null}
      {!match.rematch.allowed &&
      match.status === 'expired' &&
      isPipelineStep(match.rematch.reason) ? (
        <UpgradeNotice feature="Rematch" reason={match.rematch.reason} />
      ) : null}

      {actions.error === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
          testID="match-error"
        >
          {actions.error}
        </Text>
      )}
      {unmatched === null ? null : (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
          {unmatched}
        </Text>
      )}

      {match.status === 'unmatched' || unmatched !== null ? null : (
        <Button
          size="sm"
          variant="ghost"
          onPress={() => setUnmatchOpen(true)}
          testID="match-unmatch-open"
        >
          Unmatch or report
        </Button>
      )}

      <Sheet
        open={unmatchOpen}
        onClose={() => setUnmatchOpen(false)}
        title="Unmatch or report"
        description={`Ends the match and closes the chat with ${name}. You can also report them.`}
        testID="unmatch-sheet"
        footer={
          <Button
            variant="danger"
            loading={actions.busy === 'unmatch'}
            onPress={() => void doUnmatch()}
            testID="unmatch-confirm"
          >
            Unmatch
          </Button>
        }
      >
        <View style={{ gap: theme.space[3] }}>
          {reportReasons.length === 0 ? null : (
            <Select
              label="Report reason (optional)"
              options={[
                { value: '', label: 'Do not report' },
                ...reportReasons.map((option) => ({ value: option.key, label: option.label })),
              ]}
              value={reason}
              onChange={setReason}
            />
          )}
          <Input
            label="Anything our team should know (optional)"
            value={note}
            onChangeText={setNote}
            multiline
            maxLength={2000}
          />
        </View>
      </Sheet>
    </View>
  );
}
