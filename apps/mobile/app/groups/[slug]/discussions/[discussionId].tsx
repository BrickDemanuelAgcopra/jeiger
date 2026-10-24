/**
 * A discussion, and its replies — `/groups/:slug/discussions/:discussionId`
 * (`GRP-4`, feature map §10 Consumer "Participate").
 *
 * `discussionId` of `new` is the composer for a fresh thread. One route rather
 * than two because the group screen links to both, and a `/new` sibling beside
 * a parameterised segment is the ordering trap P54 recorded — Expo Router
 * resolves a static segment first, but only where one exists, and a route file
 * that has to be declared before another is a rule nothing here enforces. A
 * single screen that reads its own parameter cannot get the order wrong.
 *
 * ## A deleted post keeps its place
 *
 * `COMMUNITY_POST_STATUSES` is a CHECK on the table: "published ⇔ text". A
 * removed post is a bodiless tombstone so the replies hanging off it still make
 * sense, and this screen renders that rather than dropping the row — a thread
 * whose third reply vanished reads as a conversation with a hole in it.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { Discussion, DiscussionReply } from '@jeiger/contracts';
import { Button, Card, GlassSurface, Input, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import * as groups from '@/lib/api/groups';

export default function DiscussionScreen() {
  const { slug, discussionId } = useLocalSearchParams<{ slug: string; discussionId: string }>();

  if (discussionId === 'new') return <Composer slug={slug} />;
  return <Thread slug={slug} discussionId={discussionId} />;
}

/* ----------------------------------------------------------------- thread */

function Thread({ slug, discussionId }: { slug: string; discussionId: string }) {
  const theme = useTheme();
  const [group, setGroup] = useState<{ id: string } | null>(null);
  const [discussion, setDiscussion] = useState<Discussion | null>(null);
  const [replies, setReplies] = useState<readonly DiscussionReply[]>([]);
  const [body, setBody] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      const found = await groups.group(slug);
      if (found === null) {
        setLoaded(true);
        return;
      }
      setGroup({ id: found.id });
      const [thread, list] = await Promise.all([
        groups.discussion(found.id, discussionId),
        groups.discussionReplies(found.id, discussionId),
      ]);
      setDiscussion(thread);
      setReplies(list);
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setLoaded(true);
    }
  }, [discussionId, slug]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const reply = useCallback(async (): Promise<void> => {
    if (group === null) return;
    setBusy(true);
    try {
      await groups.replyToDiscussion(group.id, discussionId, body.trim());
      setBody('');
      await read();
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [body, discussionId, group, read]);

  if (!loaded) {
    return (
      <Screen testID="discussion-screen">
        <ScreenHeader title="Discussion" />
        <Loading />
      </Screen>
    );
  }

  if (discussion === null) {
    return (
      <Screen testID="discussion-screen">
        <ScreenHeader title="Discussion" />
        <ErrorState
          message={failure ?? 'That discussion could not be found.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  return (
    <Screen scroll insetBottom testID="discussion-screen">
      <ScreenHeader
        title={discussion.title ?? 'Removed discussion'}
        subtitle={`${String(replies.length)} replies`}
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[3] }}>
        <GlassSurface testID="discussion-body">
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            {discussion.status === 'published' ? (discussion.body ?? '') : 'This post was removed.'}
          </Text>
        </GlassSurface>

        {replies.length === 0 ? (
          <EmptyState icon="message-circle" title="No replies yet" />
        ) : (
          replies.map((entry) => (
            <Card variant="glass" key={entry.id} testID={`reply-${entry.id}`}>
              <View style={{ gap: theme.space[1] }}>
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {entry.author?.displayName ?? 'A member'}
                </Text>
                <Text
                  style={{
                    ...theme.type.bodySm,
                    color:
                      entry.status === 'published'
                        ? theme.colors.foreground
                        : theme.colors.foregroundSubtle,
                  }}
                >
                  {/* The tombstone keeps the reply's place in the thread. */}
                  {entry.status === 'published' ? (entry.body ?? '') : 'This reply was removed.'}
                </Text>
              </View>
            </Card>
          ))
        )}

        {failure === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.caption, color: theme.colors.danger }}
          >
            {failure}
          </Text>
        )}

        {/* Whether this viewer may reply is the API's decision: a refusal comes
            back as its own message rather than being guessed at here. */}
        <Input
          label="Reply"
          value={body}
          onChangeText={setBody}
          multiline
          numberOfLines={3}
          testID="reply-body"
        />
        <Button
          onPress={() => void reply()}
          loading={busy}
          disabled={busy || body.trim().length === 0}
          testID="reply-send"
        >
          Reply
        </Button>
      </View>
    </Screen>
  );
}

/* --------------------------------------------------------------- composer */

function Composer({ slug }: { slug: string }) {
  const theme = useTheme();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      const group = await groups.group(slug);
      if (group === null) {
        setFailure('That group could not be found.');
        return;
      }
      const created = await groups.startDiscussion(group.id, {
        title: title.trim(),
        body: body.trim(),
      });
      // Replace, so Back goes to the board rather than to a composer that has
      // already posted.
      router.replace(
        `/groups/${encodeURIComponent(slug)}/discussions/${encodeURIComponent(created.id)}`,
      );
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setBusy(false);
    }
  }, [body, slug, title]);

  return (
    <Screen scroll insetBottom testID="new-discussion-screen">
      <ScreenHeader title="Start a discussion" />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <Input label="Title" value={title} onChangeText={setTitle} testID="discussion-title" />
        <Input
          label="Say something"
          value={body}
          onChangeText={setBody}
          multiline
          numberOfLines={5}
          testID="discussion-body-input"
        />
        {failure === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.caption, color: theme.colors.danger }}
          >
            {failure}
          </Text>
        )}
        <Button
          fullWidth
          onPress={() => void start()}
          loading={busy}
          disabled={busy || title.trim().length === 0 || body.trim().length === 0}
          testID="discussion-post"
        >
          Post
        </Button>
      </View>
    </Screen>
  );
}
