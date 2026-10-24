/**
 * A listing's reviews, and the composer (`REV-1`).
 *
 * ## One review per person per entity
 *
 * `GET /reviews/:entityType/:entityId/mine` is what decides whether the
 * composer says "Write a review" or "Edit yours". Offering a second would be a
 * form that always fails, and a 409 after somebody has typed two hundred words
 * is the worst possible place to find out.
 *
 * ## The aggregate can be deliberately absent
 *
 * `REV-1`'s threshold: below it, the rating is hidden rather than shown as an
 * average of two opinions. `VisibleAggregate.displayed` is that decision, and
 * the threshold is a `config` row — so this screen renders what it is told and
 * has no number of its own.
 *
 * ## `recommended` is not a rating
 *
 * `REV-2` splits reviews into recommended and not, defaulting to **true** until
 * a detector says otherwise (P85 owns the detector). So a `recommended: false`
 * review is shown, in its own group, rather than hidden — hiding it would be
 * this screen deciding something the platform has explicitly not decided yet.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { Review, VisibleAggregate } from '@jeiger/contracts';
import { Badge, Button, Card, Icon, Input, Sheet, Tag, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import { myReview, reviewSummary, reviews, voteHelpful, writeReview } from '@/lib/api/content';
import { business } from '@/lib/api/discovery';

/** The five stars `RatingSchema` allows. */
const RATINGS = [1, 2, 3, 4, 5] as const;

export default function ReviewsScreen() {
  const theme = useTheme();
  const { slug } = useLocalSearchParams<{ slug: string }>();

  const [entityId, setEntityId] = useState<string | null>(null);
  const [items, setItems] = useState<readonly Review[]>([]);
  const [summary, setSummary] = useState<VisibleAggregate | null>(null);
  const [mine, setMine] = useState<Review | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    if (slug === undefined) return;

    try {
      // The reviews are keyed by entity **id**, and the route carries a slug.
      // One extra read rather than a second route that takes a slug: the
      // listing screen has already warmed it, and inventing an id-by-slug
      // endpoint for reviews would be a route that exists for one caller.
      const listing = await business(slug);
      setEntityId(listing.id);

      const [page, aggregate, own] = await Promise.all([
        reviews({ entityType: 'business', entityId: listing.id, sort: 'recency' }),
        reviewSummary('business', listing.id).catch(() => null),
        myReview('business', listing.id),
      ]);

      setItems(page.items);
      setSummary(aggregate);
      setMine(own);
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, [slug]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (phase === 'loading') {
    return (
      <Screen testID="reviews-screen">
        <ScreenHeader title="Reviews" />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="reviews-screen">
        <ScreenHeader title="Reviews" />
        <ErrorState message={error ?? 'Could not load reviews.'} onRetry={() => void read()} />
      </Screen>
    );
  }

  const recommended = items.filter((review) => review.recommended);
  const other = items.filter((review) => !review.recommended);

  return (
    <Screen testID="reviews-screen">
      <ScreenHeader
        title="Reviews"
        {...(summary?.displayed === true && summary.rating !== null
          ? { subtitle: `${summary.rating.toFixed(1)} average` }
          : {})}
        right={
          <Button size="sm" onPress={() => setComposerOpen(true)} testID="write-review">
            {mine === null ? 'Write' : 'Edit yours'}
          </Button>
        }
      />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[3],
        }}
        testID="review-list"
      >
        {summary !== null && !summary.displayed ? (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            Not enough reviews to show an average yet.
          </Text>
        ) : null}

        {items.length === 0 ? (
          <EmptyState
            icon="star"
            title="No reviews yet"
            message="Be the first to say what it is like."
            testID="reviews-empty"
          />
        ) : null}

        {recommended.map((review) => (
          <ReviewCard key={review.id} review={review} onVoted={() => void read()} />
        ))}

        {other.length === 0 ? null : (
          <>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              {/* `REV-2`'s split, named plainly rather than hidden. */}
              Not currently recommended
            </Text>
            {other.map((review) => (
              <ReviewCard key={review.id} review={review} onVoted={() => void read()} />
            ))}
          </>
        )}
      </ScrollView>

      <Composer
        open={composerOpen}
        existing={mine}
        entityId={entityId}
        onClose={() => setComposerOpen(false)}
        onSaved={() => {
          setComposerOpen(false);
          void read();
        }}
      />
    </Screen>
  );
}

function ReviewCard({ review, onVoted }: { review: Review; onVoted: () => void }) {
  const theme = useTheme();

  return (
    <Card variant="glass" testID={`review-${review.id}`}>
      <View style={{ gap: theme.space[2] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Icon name="star" size={16} color={theme.colors.brand} />
          <Text style={{ ...theme.type.price, color: theme.colors.foreground }}>
            {String(review.rating)}
          </Text>
          {review.editedAt === null ? null : <Badge size="sm">Edited</Badge>}
        </View>

        {review.text === null ? null : (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {review.text}
          </Text>
        )}

        {/*
          The owner's replies, public and — for the review's own author — their
          private thread. The API decides which are visible; this renders what
          it was given rather than filtering, because a client that filtered
          would be a second, weaker copy of that rule.
        */}
        {review.replies.map((reply) => (
          <View
            key={reply.id}
            style={{
              paddingLeft: theme.space[3],
              borderLeftWidth: 2,
              borderLeftColor: theme.colors.border,
              gap: theme.space[1],
            }}
          >
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>
              {reply.visibility === 'private' ? 'Private reply' : 'Owner reply'}
            </Text>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              {reply.body}
            </Text>
          </View>
        ))}

        <Button
          variant="ghost"
          size="sm"
          onPress={() => {
            void voteHelpful(review.id, review.votedHelpful !== true)
              .then(onVoted)
              .catch(() => undefined);
          }}
          testID={`helpful-${review.id}`}
        >
          {review.votedHelpful === true
            ? `Helpful · ${String(review.helpfulCount)}`
            : `Mark helpful · ${String(review.helpfulCount)}`}
        </Button>
      </View>
    </Card>
  );
}

/**
 * The composer.
 *
 * `rating` is required and `text` is not, because feature map §16's first row
 * is "1–5 star rating **+** written review" and `ReviewWrite` makes the rating
 * the mandatory half: a review with no rating is a comment.
 */
function Composer({
  open,
  existing,
  entityId,
  onClose,
  onSaved,
}: {
  open: boolean;
  existing: Review | null;
  entityId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const theme = useTheme();
  const [rating, setRating] = useState(existing?.rating ?? 0);
  const [text, setText] = useState(existing?.text ?? '');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);

  const save = async (): Promise<void> => {
    if (entityId === null) return;
    setBusy(true);
    setError(null);
    setFields({});

    try {
      await writeReview('business', entityId, {
        rating,
        ...(text.trim() === '' ? {} : { text: text.trim() }),
      });
      onSaved();
    } catch (caught) {
      setError(describeError(caught));
      setFields(fieldErrorsOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={existing === null ? 'Write a review' : 'Edit your review'}
      footer={
        <Button
          fullWidth
          loading={busy}
          disabled={rating === 0}
          onPress={() => void save()}
          testID="review-save"
        >
          {existing === null ? 'Post review' : 'Save changes'}
        </Button>
      }
      testID="review-composer"
    >
      <View style={{ gap: theme.space[4] }}>
        <View style={{ gap: theme.space[2] }}>
          <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
            Your rating (required)
          </Text>
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            {RATINGS.map((value) => (
              <Tag
                key={value}
                selected={rating === value}
                onToggle={() => setRating(value)}
                testID={`rating-${String(value)}`}
              >
                {String(value)}
              </Tag>
            ))}
          </View>
          {fields['rating'] === undefined ? null : (
            <Text style={{ ...theme.type.caption, color: theme.colors.stateExpired }}>
              {fields['rating']}
            </Text>
          )}
        </View>

        <Input
          label="What was it like?"
          hint="Optional."
          value={text}
          onChangeText={setText}
          multiline
          {...(fields['text'] === undefined ? {} : { error: fields['text'] })}
          testID="review-text"
        />

        {error === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.stateExpired }}
            testID="review-error"
          >
            {error}
          </Text>
        )}
      </View>
    </Sheet>
  );
}
