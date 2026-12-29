/**
 * What people said about this listing, and answering it —
 * `/b/:businessId/reviews` (TASK-312 · `REV-1`, `BIZ-14`), and what a review
 * alert opens.
 *
 * Who will read a reply is chosen, never defaulted, and cannot change later: a
 * private apology must not become public by an unread control. An audience the
 * platform has switched off, or a review answered often enough, is the API's
 * sentence, and the words typed are kept.
 *
 * A reply may start as an AI draft (TASK-333 · `INB-2`, `AI-1`): asked for by
 * a press, put in the box below anything already typed, and never posted by
 * anything but Post reply.
 */

import { useCallback, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  REPLY_TEXT_CEILING,
  ReviewReplyWriteSchema,
  dashboardPath,
  type ReplyVisibility,
  type Review,
  type VisibleAggregate,
} from '@jeiger/contracts';
import { Badge, Button, GlassSurface, Icon, Input, Radio, useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { Line, Notice } from '@/components/business/parts';
import { ReplyDraft } from '@/components/business/ReplyDraft';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { replyToReview } from '@/lib/api/business-counter';
import { draftReviewReply } from '@/lib/api/business-drafts';
import { reviewSummary, reviews } from '@/lib/api/content';
import { refusalOf } from '@/lib/api/refusal';
import { counted } from '@/lib/business/booking-copy';
import { REVIEW_DRAFT_WORDS } from '@/lib/business/draft-copy';
import { useRead } from '@/lib/business/use-read';

const PAGE = 25;

const AUDIENCES = [
  {
    value: 'public',
    label: 'Publicly',
    description: 'Everyone reading the review sees this.',
  },
  {
    value: 'private',
    label: 'Privately',
    description: 'Only the person who wrote the review sees this.',
  },
] as const satisfies readonly { value: ReplyVisibility; label: string; description: string }[];

export default function BusinessReviewsScreen() {
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  return (
    <BusinessFrame
      businessId={businessId}
      path={dashboardPath(businessId, 'reviews')}
      title="Reviews"
      permission="permission.business.edit"
    >
      {(business) => <Reviews key={business.id} businessId={business.id} name={business.name} />}
    </BusinessFrame>
  );
}

function Reviews({ businessId, name }: { readonly businessId: string; readonly name: string }) {
  const theme = useTheme();
  const [more, setMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // A ref, so asking for more is the same question to `useRead`: the list, and
  // a reply half typed in it, stay on the screen.
  const pages = useRef(1);

  const read = useCallback(async () => {
    const [summary, ...answers] = await Promise.all([
      reviewSummary('business', businessId).catch(() => null),
      ...Array.from({ length: pages.current }, (_, page) =>
        reviews({
          entityType: 'business',
          entityId: businessId,
          sort: 'recency',
          limit: PAGE,
          offset: page * PAGE,
        }),
      ),
    ]);
    // A review written between two pages puts one row on both.
    const items = new Map(answers.flatMap((page) => page.items).map((row) => [row.id, row]));
    const total = answers[0]?.total ?? 0;
    return { summary, items: [...items.values()], more: pages.current * PAGE < total };
  }, [businessId]);
  const { state, reload } = useRead(read);

  return (
    <Screen insetBottom testID="business-reviews">
      <ScreenHeader title="Reviews" subtitle={name} />
      {state.kind === 'loading' ? (
        <Loading />
      ) : state.kind === 'failed' ? (
        <ErrorState message={state.message} onRetry={() => void reload()} />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: theme.space[3], gap: theme.space[3] }}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void reload().finally(() => setRefreshing(false));
              }}
            />
          }
        >
          <Notice message={state.stale} testID="reviews-stale" />
          {state.value.items.length === 0 ? (
            <EmptyState icon="star" title="No reviews yet" testID="business-reviews-empty" />
          ) : (
            <>
              <Line muted parts={summaryParts(state.value.summary)} testID="reviews-summary" />
              {state.value.items.map((review) => (
                <ReviewCard key={review.id} review={review} onReplied={reload} />
              ))}
            </>
          )}
          {state.value.more ? (
            <Button
              variant="secondary"
              loading={more}
              onPress={() => {
                pages.current += 1;
                setMore(true);
                void reload().finally(() => setMore(false));
              }}
              testID="reviews-more"
            >
              Show more
            </Button>
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}

function summaryParts(summary: VisibleAggregate | null): readonly string[] {
  if (summary === null) return [];
  const count = counted(summary.reviewCount, 'review', 'reviews');
  return summary.displayed && summary.rating !== null
    ? [`${summary.rating.toFixed(1)} average`, count]
    : [count, 'Not enough yet to show an average publicly'];
}

function ReviewCard({
  review,
  onReplied,
}: {
  readonly review: Review;
  readonly onReplied: () => Promise<void>;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [audience, setAudience] = useState<ReplyVisibility | undefined>(undefined);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const sending = useRef(false);
  const id = `review-${review.id}`;

  const send = async (): Promise<void> => {
    if (sending.current) return;
    if (audience === undefined) {
      setProblem('Choose who will see your reply.');
      return;
    }
    const parsed = ReviewReplyWriteSchema.safeParse({ visibility: audience, body });
    if (!parsed.success) {
      setProblem('Write a reply first.');
      return;
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await replyToReview(review.id, parsed.data);
      setOpen(false);
      setBody('');
      setAudience(undefined);
      setDone(true);
    } catch (caught) {
      const refusal = refusalOf(caught, 'Your reply could not be posted. Try again.');
      setProblem(
        refusal.code === 'network'
          ? 'No answer came back, so your reply may have been posted. Check above before you send it again.'
          : refusal.message,
      );
    }
    // After a failure too: a reply whose answer was lost is drawn above.
    await onReplied();
    sending.current = false;
    setBusy(false);
  };

  return (
    <GlassSurface padding={theme.space[4]} testID={id}>
      <View style={{ gap: theme.space[2] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Icon name="star" size={16} color={theme.colors.brand} />
          <Text
            accessibilityLabel={`Rated ${String(review.rating)}`}
            style={{ ...theme.type.price, color: theme.colors.foreground, flex: 1 }}
          >
            {String(review.rating)}
          </Text>
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
            {new Date(review.createdAt).toLocaleDateString()}
          </Text>
        </View>
        <Line parts={[review.text]} />

        {review.replies.map((reply) => (
          <View
            key={reply.id}
            style={{
              alignItems: 'flex-start',
              paddingLeft: theme.space[3],
              borderLeftWidth: 2,
              borderLeftColor: theme.colors.border,
              gap: theme.space[1],
            }}
            testID={`reply-${reply.id}`}
          >
            <Badge size="sm">
              {reply.visibility === 'public' ? 'Public reply' : 'Private reply'}
            </Badge>
            <Line muted parts={[reply.body]} />
          </View>
        ))}

        <Notice message={done ? 'You replied.' : null} tone="success" testID={`${id}-done`} />
        {open ? (
          <View style={{ gap: theme.space[3] }}>
            <Radio
              label="Who sees your reply"
              options={AUDIENCES}
              {...(audience === undefined ? {} : { value: audience })}
              onChange={(value) => {
                setAudience(value);
                setProblem(null);
              }}
              testID={`${id}-audience`}
            />
            {/* TASK-333: a draft fills the box; who sees it, and posting it, stay with the person. */}
            <ReplyDraft
              ask={() => draftReviewReply(review.id)}
              current={body}
              onDraft={(text) => {
                setBody(text);
                setProblem(null);
              }}
              words={REVIEW_DRAFT_WORDS}
              limit={REPLY_TEXT_CEILING}
              disabled={busy}
              testID={`${id}-draft`}
            />
            <Input
              label="Your reply"
              value={body}
              onChangeText={(text) => {
                setBody(text);
                setProblem(null);
              }}
              multiline
              maxLength={REPLY_TEXT_CEILING}
              testID={`${id}-body`}
            />
            <Notice message={problem} testID={`${id}-problem`} />
            <Button loading={busy} onPress={() => void send()} testID={`${id}-send`}>
              Post reply
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onPress={() => setOpen(false)}
              testID={`${id}-close`}
            >
              Never mind
            </Button>
          </View>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              setDone(false);
              setProblem(null);
              setOpen(true);
            }}
            testID={`${id}-reply`}
          >
            Reply
          </Button>
        )}
      </View>
    </GlassSurface>
  );
}
