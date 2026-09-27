/**
 * One question with **every** answer (`QA-1`; TASK-094g).
 *
 * The screen the new-answer notice opens: the seeded `deep_link_tpl` is
 * `/biz/{{businessSlug}}/qa/{{questionId}}` (`QA_DEEP_LINK_TEMPLATES`), and a
 * test resolves that path to this file, because Expo Router's typed routes are
 * not checked in CI (q687) and a moved file would break every push silently.
 *
 * The answer composer's bound is the listing's `answerMax`, read from the owner
 * with the question's own `businessId` — so the screen works from a push that
 * carries nothing but the two path segments. A question that is gone, not
 * visible, or on a platform with Q&A off is one sentence.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { Link, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { QaQuestion, QaRules } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { QaQuestionCard } from '@/components/qa/QaCards';
import { describeError } from '@/lib/api/describe';
import { qaQuestion, qaRules } from '@/lib/api/qa';
import { isRefused } from '@/lib/api/refusal';
import { QA_COPY } from '@/lib/qa-copy';
import { qaScreenPath, readQuestionId } from '@/lib/qa-routes';
import { sessionState } from '@/lib/session/session-store';

type Loaded =
  | { readonly kind: 'none' }
  | { readonly kind: 'ready'; readonly question: QaQuestion; readonly rules: QaRules | null };

export default function QaQuestionScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ slug: string; questionId: string }>();
  const slug = params.slug;
  const questionId = readQuestionId(params.questionId);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signedIn = sessionState().tokens !== null;

  const read = useCallback(async (): Promise<void> => {
    setError(null);
    if (questionId === undefined) {
      setData({ kind: 'none' });
      return;
    }
    try {
      const question = await qaQuestion(questionId);
      if (question === null || isRefused(question)) {
        setData({ kind: 'none' });
        return;
      }
      const rules = await qaRules(question.businessId);
      setData({
        kind: 'ready',
        question,
        rules: rules === null || isRefused(rules) ? null : rules,
      });
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [questionId]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const back =
    slug === undefined ? null : (
      <Link href={qaScreenPath(slug)} asChild>
        <Button variant="secondary" fullWidth testID="qa-back-to-all">
          {QA_COPY.backToAll}
        </Button>
      </Link>
    );

  if (error !== null) {
    return (
      <Screen scroll insetBottom testID="qa-question-screen">
        <ScreenHeader title={QA_COPY.title} />
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (data === null) {
    return (
      <Screen testID="qa-question-screen">
        <ScreenHeader title={QA_COPY.title} />
        <Loading />
      </Screen>
    );
  }

  return (
    <Screen scroll insetBottom testID="qa-question-screen">
      <ScreenHeader title={QA_COPY.title} />
      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        {data.kind === 'none' || slug === undefined ? (
          <Text
            testID="qa-question-missing"
            style={{ ...theme.type.body, color: theme.colors.foregroundMuted }}
          >
            {QA_COPY.noSection}
          </Text>
        ) : (
          <QaQuestionCard
            question={data.question}
            businessSlug={slug}
            signedIn={signedIn}
            // Rules unreadable: no composer rather than a bound this app made up.
            answerMax={data.rules?.answerMax ?? null}
            full
            onChanged={read}
          />
        )}
        {back}
      </View>
    </Screen>
  );
}
