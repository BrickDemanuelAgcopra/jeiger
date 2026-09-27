/**
 * A listing's questions and answers (`QA-1`, feature map §20; TASK-094g — the
 * twin of the web's `/biz/:slug/qa`).
 *
 * The path is `businessQaPath`'s, so a web link shared to the phone opens this
 * screen. What is on it, top to bottom: the grounded AI answer (a button, never
 * a read — each press is a model call, P83b), the ask composer bounded by the
 * owner's own limits (`GET …/qa/rules`), and the questions with their first
 * answers, ordered most helpful or newest, paged with "More questions".
 *
 * ## No section at all is a real answer
 *
 * `business_qa` off answers 503 on the reads, and a listing the viewer may not
 * see answers 404 — both are "there is no questions section on this listing",
 * a sentence rather than an error. A category without Q&A answers
 * `canAsk: false` and still lists what people asked before, so the composer is
 * replaced by the sentence that says why (§29 sells no tier, so there is
 * nothing to upgrade to).
 *
 * ## Every write re-reads what is shown
 *
 * An ask, an answer, a vote or a follow is followed by `qaQuestionsUpTo`, the
 * pages on screen read again — the counts and states are the server's, never
 * patched in place.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { QaQuestionPage, QaRules, QaSort } from '@jeiger/contracts';
import { Button, Tabs, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { QaAiPanel } from '@/components/qa/QaAiPanel';
import { QaQuestionCard } from '@/components/qa/QaCards';
import { QaComposer } from '@/components/qa/QaComposer';
import { describeError } from '@/lib/api/describe';
import { business, type Listing } from '@/lib/api/discovery';
import { qaQuestionsUpTo, qaRules } from '@/lib/api/qa';
import { isRefused } from '@/lib/api/refusal';
import { QA_COPY, questionCountTitle } from '@/lib/qa-copy';
import { readQaSort } from '@/lib/qa-routes';
import { sessionState } from '@/lib/session/session-store';

type Loaded =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'ready';
      readonly listing: Listing;
      readonly rules: QaRules;
      readonly page: QaQuestionPage;
    };

export default function BusinessQaScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ slug: string; sort?: string }>();
  const slug = params.slug;
  const [sort, setSort] = useState<QaSort>(readQaSort(params.sort));
  const [pages, setPages] = useState(1);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signedIn = sessionState().tokens !== null;

  const read = useCallback(
    async (next: { sort: QaSort; pages: number }): Promise<void> => {
      if (slug === undefined) return;
      setError(null);
      try {
        const listing = await business(slug);
        const [rules, page] = await Promise.all([
          qaRules(listing.id),
          qaQuestionsUpTo(listing.id, next),
        ]);
        // 503 (`business_qa` off) and 404 (not visible) alike: no section here.
        if (rules === null || isRefused(rules) || page === null || isRefused(page)) {
          setData({ kind: 'none' });
          return;
        }
        setData({ kind: 'ready', listing, rules, page });
      } catch (caught) {
        setError(describeError(caught));
      }
    },
    [slug],
  );

  useFocusEffect(
    useCallback(() => {
      void read({ sort, pages });
    }, [read, sort, pages]),
  );

  const reread = useCallback(() => read({ sort, pages }), [read, sort, pages]);

  if (error !== null) {
    return (
      <Screen scroll insetBottom testID="qa-screen">
        <ScreenHeader title={QA_COPY.title} />
        <ErrorState message={error} onRetry={() => void reread()} />
      </Screen>
    );
  }

  if (data === null) {
    return (
      <Screen testID="qa-screen">
        <ScreenHeader title={QA_COPY.title} />
        <Loading />
      </Screen>
    );
  }

  if (data.kind === 'none') {
    return (
      <Screen scroll insetBottom testID="qa-screen">
        <ScreenHeader title={QA_COPY.title} />
        <Text
          testID="qa-no-section"
          style={{
            ...theme.type.body,
            color: theme.colors.foregroundMuted,
            padding: theme.space[4],
          }}
        >
          {QA_COPY.noSection}
        </Text>
      </Screen>
    );
  }

  const { listing, rules, page } = data;

  return (
    <Screen scroll insetBottom testID="qa-screen">
      <ScreenHeader title={QA_COPY.title} subtitle={listing.name} />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[5] }}>
        {signedIn ? (
          <QaAiPanel
            businessId={listing.id}
            businessName={listing.name}
            maxLength={rules.questionMax}
          />
        ) : null}

        <View style={{ gap: theme.space[2] }}>
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.title, color: theme.colors.foreground }}
          >
            {QA_COPY.askHeading(listing.name)}
          </Text>
          {!signedIn ? (
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {QA_COPY.signInToAsk}
            </Text>
          ) : rules.canAsk ? (
            <QaComposer
              mode="ask"
              subjectId={listing.id}
              maxLength={rules.questionMax}
              onSaved={reread}
            />
          ) : (
            <Text
              testID="qa-category-off"
              style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            >
              {QA_COPY.categoryOff}
            </Text>
          )}
        </View>

        <View style={{ gap: theme.space[2] }}>
          <Text
            accessibilityRole="header"
            testID="qa-count"
            style={{ ...theme.type.title, color: theme.colors.foreground }}
          >
            {questionCountTitle(page.total)}
          </Text>
          <Tabs
            label={QA_COPY.sortLabel}
            variant="segmented"
            items={[
              { id: 'helpful', label: QA_COPY.sort.helpful },
              { id: 'newest', label: QA_COPY.sort.newest },
            ]}
            value={sort}
            onChange={(next) => {
              setSort(next);
              setPages(1);
            }}
            testID="qa-sort"
          />

          {page.items.length === 0 ? (
            <Text
              testID="qa-empty"
              style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            >
              {QA_COPY.noQuestionsYet}
            </Text>
          ) : (
            page.items.map((question) => (
              <QaQuestionCard
                key={question.id}
                question={question}
                businessSlug={listing.slug}
                signedIn={signedIn}
                answerMax={rules.answerMax}
                full={false}
                onChanged={reread}
              />
            ))
          )}

          {page.hasMore ? (
            <Button
              variant="secondary"
              // One more page; the focus effect re-reads every page with it.
              onPress={() => setPages((count) => count + 1)}
              testID="qa-more"
            >
              {QA_COPY.moreQuestions}
            </Button>
          ) : null}
        </View>
      </View>
    </Screen>
  );
}
