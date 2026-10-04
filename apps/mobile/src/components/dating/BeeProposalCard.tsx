/**
 * One person Bee proposed, on the phone (TASK-105e · `DATE-7`; ADR-161 §3).
 * The web's `ProposalCard` + `BeeProposalActions`, natively.
 *
 * The card is the other person's public card (`personCards`, Discover's way of
 * drawing somebody by id), why Bee chose them (`beeWhyOf`), and what this
 * person can do now (`beeProposalStepOf`): Accept and Decline, each named with
 * the person, while it is open and unanswered; otherwise a sentence. The other
 * person's answer is never shown — only a match says both said yes.
 *
 * The outcome goes to the section's provider, because the answer re-reads the
 * screen and this card's buttons with it.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import {
  beeProposalStepOf,
  beeWhyOf,
  type BeeProposal,
  type BeeRespondResult,
  type BeeResponse,
} from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { useDatingOutcome } from '@/components/dating/outcome';
import { PersonCardView } from '@/components/dating/PersonCardView';
import type { PersonCard } from '@/lib/api/dating';
import { refusalOf } from '@/lib/api/refusal';
import { BEE_COPY, BEE_STEP_COPY, beeAnswerByLabel, beeWhySentence } from '@/lib/bee-copy';

const COPY = BEE_COPY.proposals;

export interface BeeProposalCardProps {
  readonly proposal: BeeProposal;
  readonly person: PersonCard | null;
  readonly respond: (proposalId: string, response: BeeResponse) => Promise<BeeRespondResult>;
  /** Re-read the proposals after an answer. */
  readonly onAnswered: () => void;
}

export function BeeProposalCard({ proposal, person, respond, onAnswered }: BeeProposalCardProps) {
  const theme = useTheme();
  const { show } = useDatingOutcome();
  const [busy, setBusy] = useState<BeeResponse | null>(null);
  const name = person?.name ?? COPY.someone;
  const step = beeProposalStepOf(proposal);
  const why = beeWhySentence(beeWhyOf(proposal));

  const answer = async (response: BeeResponse): Promise<void> => {
    setBusy(response);
    try {
      const result = await respond(proposal.id, response);
      show(
        result.matched
          ? { kind: 'match', name }
          : { kind: response === 'decline' ? 'beeDeclined' : 'beeAccepted', name },
      );
      onAnswered();
    } catch (caught) {
      show({ kind: 'refused', message: refusalOf(caught, COPY.refused).message });
    } finally {
      setBusy(null);
    }
  };

  const body = (
    <View style={{ gap: theme.space[2] }}>
      {why === null ? null : (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }} testID="bee-why">
          {why}
        </Text>
      )}
      {step === 'answer' ? (
        <>
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
            {COPY.answerBy(beeAnswerByLabel(proposal.expiresAt))}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
            {(['decline', 'accept'] as const).map((response) => (
              <Button
                key={response}
                size="sm"
                variant={response === 'accept' ? 'uv' : 'secondary'}
                loading={busy === response}
                disabled={busy !== null}
                onPress={() => void answer(response)}
                accessibilityLabel={COPY[response](name)}
                testID={`bee-${response}`}
              >
                {COPY[response](name)}
              </Button>
            ))}
          </View>
        </>
      ) : (
        <View style={{ gap: theme.space[2] }}>
          <Text
            style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
            testID={`bee-step-${step}`}
          >
            {BEE_STEP_COPY[step](name)}
          </Text>
          {step === 'matched' ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => router.replace('/dating/matches')}
              testID="bee-to-matches"
            >
              {COPY.toMatches}
            </Button>
          ) : null}
        </View>
      )}
    </View>
  );

  return (
    <View testID={`bee-proposal-${proposal.id}`}>
      {person === null ? (
        <View
          accessibilityLabel={name}
          style={{
            gap: theme.space[3],
            padding: theme.space[4],
            borderRadius: theme.radius.card,
            borderWidth: 1,
            borderColor: theme.colors.border,
          }}
        >
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.h3, color: theme.colors.foreground }}
          >
            {name}
          </Text>
          {body}
        </View>
      ) : (
        <PersonCardView person={person}>{body}</PersonCardView>
      )}
    </View>
  );
}
