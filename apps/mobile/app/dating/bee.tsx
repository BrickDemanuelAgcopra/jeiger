/**
 * `/dating/bee` — Dates powered by Bee on the phone (TASK-105e · `DATE-7`;
 * feature map §15 "Dates powered by Bee (AI assistant, questionnaire,
 * no-swipe matching, invite-only pilot)"; ADR-161). The web's `/dating/bee`,
 * at the same path, so one stored link opens the same screen on both.
 *
 * ## Who sees it is the API's answer
 *
 * `GET /me/dating/bee` says `offered: false` to everybody outside the pilot —
 * not invited, the wrong country, the flag off, the People-deck arm of the
 * `bee_pilot` experiment or no experiment running (q1083) — and nothing else,
 * so this screen says the pilot is not open to them and draws no question.
 * The read records the person's `bee_pilot` exposure itself (ADR-161 §2).
 * There is no Bee tab (q1089): the way in is the invitation above the deck.
 *
 * ## Onboarding, then the questionnaire, then the proposals
 *
 * What Bee is and what it shares comes first; then the questionnaire; and
 * once every required question is answered, the proposals. The first
 * proposals read of a UTC day **draws** that day's set (q1086), so it is asked
 * only when the questionnaire is complete.
 *
 * The phone's words are English (it has no message catalogue), so the
 * questions are drawn in English too, falling back as the web does
 * (`beeText`) — never a Spanish question inside an English screen.
 */

import { ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { BEE_FALLBACK_LOCALE, type BeeHome, type BeeProposalPage } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { BeeProposalCard } from '@/components/dating/BeeProposalCard';
import { BeeQuestionnaire } from '@/components/dating/BeeQuestionnaire';
import { Notice, RefusedSection } from '@/components/dating/parts';
import { ErrorState, Loading } from '@/components/Screen';
import { beeHome, beeProposals, respondToBee, saveBeeAnswers } from '@/lib/api/bee';
import { isRefused, personCards, type PersonCard, type Read } from '@/lib/api/dating';
import { BEE_COPY, BEE_PAGE_REASON_COPY } from '@/lib/bee-copy';
import { useDatingRead } from '@/lib/dating/use-dating-read';

interface BeeState {
  readonly home: Read<BeeHome>;
  /** `undefined` while the questionnaire is incomplete — the proposals were not asked. */
  readonly proposals: Read<BeeProposalPage> | undefined;
  readonly people: ReadonlyMap<string, PersonCard>;
}

async function readBee(): Promise<BeeState> {
  const home = await beeHome();
  if (home === null || isRefused(home) || !home.offered || !home.complete) {
    return { home, proposals: undefined, people: new Map() };
  }
  const proposals = await beeProposals();
  const items = proposals === null || isRefused(proposals) ? [] : proposals.items;
  const cards = await personCards(items.map((item) => ({ userId: item.counterpartId })));
  return { home, proposals, people: new Map(cards.map((card) => [card.userId, card])) };
}

export default function BeeScreen() {
  const theme = useTheme();
  const read = useDatingRead(readBee);
  const reload = (): void => void read.reload();

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }

  const { home, proposals, people } = read.value;
  const padded = { padding: theme.space[4], gap: theme.space[4] } as const;
  const intro = (
    <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
      {BEE_COPY.intro}
    </Text>
  );

  if (home === null || isRefused(home)) {
    return (
      <View style={padded} testID="dating-bee">
        {intro}
        {home === null ? (
          <Notice testID="bee-unavailable">{BEE_COPY.unavailable}</Notice>
        ) : (
          <RefusedSection refused={home} feature={BEE_COPY.title} />
        )}
      </View>
    );
  }

  if (!home.offered) {
    return (
      <View style={padded} testID="dating-bee">
        {intro}
        <Notice
          testID="bee-not-offered"
          action={
            <Button size="sm" variant="secondary" onPress={() => router.replace('/dating')}>
              {BEE_COPY.backToPeople}
            </Button>
          }
        >
          {BEE_COPY.notOffered}
        </Notice>
      </View>
    );
  }

  const q = BEE_COPY.questionnaire;
  return (
    <ScrollView contentContainerStyle={padded} testID="dating-bee">
      {intro}

      <View style={{ gap: theme.space[2] }} testID="bee-how">
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.h3, color: theme.colors.foreground }}
        >
          {BEE_COPY.how.heading}
        </Text>
        {BEE_COPY.how.points.map((point) => (
          <Text key={point} style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            {`• ${point}`}
          </Text>
        ))}
      </View>

      <View style={{ gap: theme.space[3] }}>
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.h3, color: theme.colors.foreground }}
        >
          {q.heading}
        </Text>
        <Text
          style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
          testID={home.complete ? 'bee-complete' : 'bee-incomplete'}
        >
          {home.questions.length === 0 ? q.none : home.complete ? q.complete : q.incomplete}
        </Text>
        {home.questions.length === 0 ? null : (
          <BeeQuestionnaire
            // A changed catalogue starts a fresh draft; a re-read of the same one keeps the picks.
            key={home.questions.map((question) => question.key).join('|')}
            questions={home.questions}
            answers={home.answers}
            locale={BEE_FALLBACK_LOCALE}
            save={saveBeeAnswers}
            onSaved={reload}
          />
        )}
      </View>

      {proposals === undefined ? null : (
        <ProposalsSection proposals={proposals} people={people} onAnswered={reload} />
      )}
    </ScrollView>
  );
}

function ProposalsSection({
  proposals,
  people,
  onAnswered,
}: {
  readonly proposals: Read<BeeProposalPage>;
  readonly people: ReadonlyMap<string, PersonCard>;
  readonly onAnswered: () => void;
}) {
  const theme = useTheme();
  const copy = BEE_COPY.proposals;
  const heading = (
    <Text accessibilityRole="header" style={{ ...theme.type.h3, color: theme.colors.foreground }}>
      {copy.heading}
    </Text>
  );

  if (proposals === null || isRefused(proposals)) {
    return (
      <View style={{ gap: theme.space[3] }} testID="bee-proposals">
        {heading}
        {proposals === null ? (
          <Notice>{copy.none}</Notice>
        ) : (
          <RefusedSection refused={proposals} feature={copy.heading} />
        )}
      </View>
    );
  }

  return (
    <View style={{ gap: theme.space[3] }} testID="bee-proposals">
      {heading}
      {proposals.reason === null ? null : (
        <Notice testID="bee-proposals-reason">{BEE_PAGE_REASON_COPY[proposals.reason]}</Notice>
      )}
      {proposals.items.length === 0 ? (
        proposals.reason === null ? (
          <Notice testID="bee-no-proposals">{copy.none}</Notice>
        ) : null
      ) : (
        proposals.items.map((proposal) => (
          <BeeProposalCard
            key={proposal.id}
            proposal={proposal}
            person={people.get(proposal.counterpartId) ?? null}
            respond={respondToBee}
            onAnswered={onAnswered}
          />
        ))
      )}
    </View>
  );
}
