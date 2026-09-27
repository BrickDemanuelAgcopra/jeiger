/**
 * One question with its answers, and one answer — feature map §20 row 1
 * (`QA-1`; TASK-094g, the twin of the web's `qa-question-card.tsx` and
 * `qa-answer-card.tsx`).
 *
 * ## Which controls appear is `@jeiger/contracts`'
 *
 * `qaQuestionControls` and `qaAnswerControls` decide Answer, Follow, Report and
 * the vote for both surfaces, so the phone never draws a button the API would
 * refuse — Report on your own question, Follow on a tombstone.
 *
 * ## Nothing is optimistic
 *
 * A vote or a follow calls the API and then `onChanged`, which re-reads what
 * the screen shows: the helpful count, `votedHelpful` and `followedByViewer`
 * are the server's answer, never the phone's guess (the web's rule). The
 * toggles are `Tag`s so a screen reader hears their selected state.
 *
 * ## The owner indicator is derived per read
 *
 * `isOwner` and `roleLabel` are the roles held at this listing **now** (q560),
 * so an answer from somebody who has since sold the business stops calling
 * them Owner. Neither is a job title the business typed.
 */

import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import {
  qaAnswerControls,
  qaQuestionControls,
  type QaAnswer,
  type QaQuestion,
} from '@jeiger/contracts';
import { Badge, Button, Icon, Tag, useTheme } from '@jeiger/ui-native';

import { followQaQuestion, voteQaAnswer } from '@/lib/api/qa';
import { refusalOf } from '@/lib/api/refusal';
import {
  QA_COPY,
  helpfulButton,
  helpfulCountSentence,
  seeAllAnswers,
  tombstoneSentence,
} from '@/lib/qa-copy';
import { questionScreenPath } from '@/lib/qa-routes';

import { QaComposer } from './QaComposer';
import { QaReportSheet } from './QaReportSheet';

/** A date as the device writes it — the question carries an instant, not a zone. */
function dateOf(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function Byline({
  author,
  createdAt,
  editedAt,
  ownerTestID,
}: {
  author: QaQuestion['author'];
  createdAt: string;
  editedAt: string | null;
  ownerTestID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space[2] }}
    >
      <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
        {author?.displayName ?? QA_COPY.someone}
      </Text>
      {author?.isOwner === true ? (
        <Badge tone="solid" size="sm" testID={ownerTestID}>
          {QA_COPY.fromTheBusiness}
        </Badge>
      ) : null}
      {author?.roleLabel == null ? null : <Badge size="sm">{author.roleLabel}</Badge>}
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
        {dateOf(createdAt)}
        {editedAt === null ? '' : ` · ${QA_COPY.edited}`}
      </Text>
    </View>
  );
}

function Problem({ message, testID }: { message: string | null; testID: string }) {
  const theme = useTheme();
  if (message === null) return null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      testID={testID}
      style={{ ...theme.type.bodySm, color: theme.colors.danger }}
    >
      {message}
    </Text>
  );
}

/* ------------------------------------------------------------------ answer */

export function QaAnswerCard({
  answer,
  signedIn,
  onChanged,
}: {
  answer: QaAnswer;
  signedIn: boolean;
  onChanged: () => Promise<void>;
}) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const controls = qaAnswerControls(answer, { signedIn });

  if (answer.body === null) {
    return (
      <Text
        testID={`qa-answer-${answer.id}`}
        style={{ ...theme.type.bodySm, color: theme.colors.foregroundSubtle }}
      >
        {tombstoneSentence('answer', answer.status)}
      </Text>
    );
  }

  const vote = async (helpful: boolean): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await voteQaAnswer(answer.id, helpful);
      await onChanged();
    } catch (caught) {
      setProblem(refusalOf(caught, 'That vote could not be recorded.').message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }} testID={`qa-answer-${answer.id}`}>
      <Byline
        author={answer.author}
        createdAt={answer.createdAt}
        editedAt={answer.editedAt}
        ownerTestID={`qa-owner-badge-${answer.id}`}
      />
      <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>{answer.body}</Text>

      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: theme.space[2],
        }}
      >
        {controls.vote ? (
          <Tag
            size="sm"
            selected={answer.votedHelpful}
            onToggle={(helpful) => void vote(helpful)}
            icon={<Icon name="thumbs-up" size={14} />}
            testID={`qa-vote-${answer.id}`}
          >
            {helpfulButton(answer.helpfulCount)}
          </Tag>
        ) : (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
            {helpfulCountSentence(answer.helpfulCount)}
          </Text>
        )}
        {controls.report ? (
          <Button
            size="sm"
            variant="ghost"
            iconLeft={<Icon name="flag" />}
            onPress={() => setReporting(true)}
            accessibilityLabel="Report this answer"
            testID={`qa-report-answer-${answer.id}`}
          >
            {QA_COPY.report}
          </Button>
        ) : null}
      </View>

      <Problem message={problem} testID={`qa-answer-problem-${answer.id}`} />
      {reporting ? (
        <QaReportSheet kind="answer" postId={answer.id} onClose={() => setReporting(false)} />
      ) : null}
    </View>
  );
}

/* ---------------------------------------------------------------- question */

export function QaQuestionCard({
  question,
  businessSlug,
  signedIn,
  answerMax,
  full,
  onChanged,
}: {
  question: QaQuestion;
  businessSlug: string;
  signedIn: boolean;
  /**
   * `qa.limits.answerMax`, so the composer agrees with the API — `null` when the
   * rules could not be read, and then no composer is offered rather than one
   * bounded by a number this app made up.
   */
  answerMax: number | null;
  /** The question's own page: every answer is here, and the body is not a link. */
  full: boolean;
  onChanged: () => Promise<void>;
}) {
  const theme = useTheme();
  const [answering, setAnswering] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const controls = qaQuestionControls(question, { signedIn, full });
  const open = (): void => router.push(questionScreenPath(businessSlug, question.id));

  const follow = async (following: boolean): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      // 204 with no body: the re-read is the only way to know the new state.
      await followQaQuestion(question.id, following);
      await onChanged();
    } catch (caught) {
      setProblem(refusalOf(caught, 'That could not be changed.').message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      style={{
        gap: theme.space[3],
        paddingVertical: theme.space[4],
        borderBottomWidth: 1,
        borderColor: theme.colors.border,
      }}
      testID={`qa-question-${question.id}`}
    >
      <Byline
        author={question.author}
        createdAt={question.createdAt}
        editedAt={question.editedAt}
      />

      {question.body === null ? (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundSubtle }}>
          {tombstoneSentence('question', question.status)}
        </Text>
      ) : full ? (
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.title, color: theme.colors.foreground }}
        >
          {question.body}
        </Text>
      ) : (
        // The whole question opens its thread — one target for one intention.
        <Pressable accessibilityRole="link" onPress={open} testID={`qa-open-${question.id}`}>
          <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
            {question.body}
          </Text>
        </Pressable>
      )}

      {question.answers.length === 0 ? (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          {QA_COPY.noAnswersYet}
        </Text>
      ) : (
        <View
          style={{
            gap: theme.space[3],
            borderLeftWidth: 2,
            borderColor: theme.colors.border,
            paddingLeft: theme.space[3],
          }}
        >
          {question.answers.map((answer) => (
            <QaAnswerCard
              key={answer.id}
              answer={answer}
              signedIn={signedIn}
              onChanged={onChanged}
            />
          ))}
        </View>
      )}

      {controls.hiddenAnswers > 0 ? (
        <Button size="sm" variant="ghost" onPress={open} testID={`qa-see-all-${question.id}`}>
          {seeAllAnswers(question.answerCount)}
        </Button>
      ) : null}

      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: theme.space[2],
        }}
      >
        {controls.answer && answerMax !== null ? (
          <Button
            size="sm"
            variant="secondary"
            onPress={() => setAnswering((on) => !on)}
            testID={`qa-answer-toggle-${question.id}`}
          >
            {QA_COPY.answer}
          </Button>
        ) : null}
        {controls.follow ? (
          <Tag
            size="sm"
            selected={question.followedByViewer}
            onToggle={(following) => void follow(following)}
            icon={<Icon name="bell" size={14} />}
            testID={`qa-follow-${question.id}`}
          >
            {question.followedByViewer ? QA_COPY.following : QA_COPY.follow}
          </Tag>
        ) : null}
        {controls.report ? (
          <Button
            size="sm"
            variant="ghost"
            iconLeft={<Icon name="flag" />}
            onPress={() => setReporting(true)}
            accessibilityLabel="Report this question"
            testID={`qa-report-question-${question.id}`}
          >
            {QA_COPY.report}
          </Button>
        ) : null}
      </View>

      <Problem message={problem} testID={`qa-question-problem-${question.id}`} />

      {answering && answerMax !== null ? (
        <QaComposer
          mode="answer"
          subjectId={question.id}
          maxLength={answerMax}
          onSaved={async () => {
            setAnswering(false);
            await onChanged();
          }}
        />
      ) : null}

      {reporting ? (
        <QaReportSheet kind="question" postId={question.id} onClose={() => setReporting(false)} />
      ) : null}
    </View>
  );
}
