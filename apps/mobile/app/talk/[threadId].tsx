/**
 * One Talk thread and its replies — `/talk/:threadId` (`SOC-4`; P88g, the
 * phone twin of P88e's thread page; the universal link `forumThreadPath`
 * builds lands here).
 *
 * Replies are **oldest first** and read a page at a time; "Later replies"
 * appends the next page. After a reply, an edit or a withdrawal the screen
 * re-reads as many replies as it was showing plus one (`forumRepliesUpTo`), so
 * the reply somebody just posted — always the last — is on screen and the list
 * does not jump back to its first page.
 *
 * What stands where the reply box would be is `forumReplyBox` over the
 * thread's own `canReply` and `GET /forum/rules` for the **thread's** city — a
 * locked or withdrawn thread says so whoever is reading, and a signed-out
 * reader is never told to sign in to a thread nobody can answer. A deleted
 * post keeps its place as a tombstone, so a conversation with a withdrawn
 * middle still reads as one.
 *
 * Share hands the OS the **https** link (`shareUrlFor`), never `jeiger://`,
 * which is an unclickable string to anybody without the app (P87f).
 */

import { useCallback, useState } from 'react';
import { Share, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  forumReplyBox,
  forumThreadPath,
  type ForumReply,
  type ForumRules,
  type ForumThread,
} from '@jeiger/contracts';
import { Badge, Button, Card, GlassSurface, Input, useTheme } from '@jeiger/ui-native';

import { PostActions } from '@/components/forum/PostActions';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import {
  FORUM_REPLY_PAGE_SIZE,
  forumReplies,
  forumRepliesUpTo,
  forumRules,
  forumThread,
  replyToThread,
} from '@/lib/api/forum';
import { shareUrlFor } from '@/lib/deep-links';
import {
  REPLY_BOX_SENTENCES,
  forumProblemOf,
  repliesLabel,
  tombstoneBody,
  tombstoneTitle,
  type ForumProblem,
} from '@/lib/forum-copy';
import { WITHDRAWN_BOARD_ROUTE, signInRoute } from '@/lib/forum-routes';

/** Until the rules answer, nothing may be posted: the lengths are unknown. */
const NO_RULES: ForumRules = { open: false, canPost: false, titleMax: 1, bodyMax: 1, replyMax: 1 };

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly message: string }
  | {
      readonly kind: 'found';
      readonly thread: ForumThread;
      readonly replies: readonly ForumReply[];
      readonly total: number;
      readonly rules: ForumRules;
    };

export default function TalkThreadScreen() {
  const theme = useTheme();
  const { threadId } = useLocalSearchParams<{ threadId: string }>();
  const [state, setState] = useState<Loaded>({ kind: 'loading' });
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<ForumProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const shown = state.kind === 'found' ? state.replies.length : 0;

  /** Re-read the thread and at least `want` replies. */
  const read = useCallback(
    async (want: number): Promise<void> => {
      try {
        const thread = await forumThread(threadId);
        if (thread === null) {
          setState({ kind: 'missing' });
          return;
        }
        const [page, rules] = await Promise.all([
          forumRepliesUpTo(threadId, Math.max(want, FORUM_REPLY_PAGE_SIZE)),
          forumRules(thread.city?.id).catch(() => null),
        ]);
        setState({
          kind: 'found',
          thread,
          replies: page?.items ?? [],
          total: page?.total ?? 0,
          rules: rules ?? NO_RULES,
        });
      } catch (caught) {
        setState({ kind: 'failed', message: describeError(caught) });
      }
    },
    [threadId],
  );

  useFocusEffect(
    useCallback(() => {
      void read(0);
    }, [read]),
  );

  const refresh = useCallback(() => void read(shown), [read, shown]);

  const loadMore = useCallback(async (): Promise<void> => {
    if (state.kind !== 'found') return;
    setMore(true);
    try {
      const page = await forumReplies(threadId, state.replies.length);
      if (page !== null) {
        const seen = new Set(state.replies.map((reply) => reply.id));
        setState({
          ...state,
          replies: [...state.replies, ...page.items.filter((reply) => !seen.has(reply.id))],
          total: page.total,
        });
      }
    } catch (caught) {
      setNotice(describeError(caught));
    } finally {
      setMore(false);
    }
  }, [state, threadId]);

  const send = useCallback(async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await replyToThread(threadId, draft.trim());
      setDraft('');
      await read(shown + 1);
    } catch (caught) {
      setProblem(forumProblemOf(caught, 'That reply could not be posted.', new Date()));
    } finally {
      setBusy(false);
    }
  }, [draft, read, shown, threadId]);

  const share = useCallback(async (): Promise<void> => {
    const url = shareUrlFor(forumThreadPath(threadId));
    if (url === null) {
      setNotice('Could not build a link.');
      return;
    }
    try {
      await Share.share({ message: url, url });
    } catch {
      setNotice(url);
    }
  }, [threadId]);

  if (state.kind !== 'found') {
    return (
      <Screen testID="talk-thread">
        <ScreenHeader title="Talk" />
        {state.kind === 'loading' ? (
          <Loading />
        ) : (
          <ErrorState
            message={
              state.kind === 'missing'
                ? 'This thread could not be found. It may have been removed.'
                : state.message
            }
            onRetry={() => void read(0)}
          />
        )}
      </Screen>
    );
  }

  const { thread, replies, total, rules } = state;
  const published = thread.status === 'published';
  const box = forumReplyBox(thread, rules);
  const place = [thread.city?.name, thread.category?.name]
    .map((name) => name ?? 'No longer listed')
    .join(' · ');

  return (
    <Screen scroll insetBottom testID="talk-thread">
      <ScreenHeader
        title={published ? (thread.title ?? '') : tombstoneTitle(thread.status)}
        subtitle={place}
        right={thread.locked ? <Badge size="sm">Locked</Badge> : undefined}
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[3] }}>
        <GlassSurface testID="talk-thread-body">
          <View style={{ gap: theme.space[2] }}>
            <Byline author={thread.author} at={thread.createdAt} edited={thread.editedAt} />
            <Text
              selectable={published}
              style={{
                ...theme.type.body,
                color: published ? theme.colors.foreground : theme.colors.foregroundSubtle,
              }}
            >
              {published ? (thread.body ?? '') : tombstoneBody(thread.status)}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
              {published ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => void share()}
                  testID="talk-thread-share"
                >
                  Share
                </Button>
              ) : null}
              <PostActions
                target={{ kind: 'thread', post: thread, hasReplies: total > 0 }}
                limits={rules}
                onChanged={refresh}
                onWithdrawn={() => router.replace(WITHDRAWN_BOARD_ROUTE as never)}
              />
            </View>
          </View>
        </GlassSurface>

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            selectable
            testID="talk-thread-notice"
            style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
          >
            {notice}
          </Text>
        )}

        <Text
          accessibilityRole="header"
          style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
        >
          {repliesLabel(thread.replyCount)}
        </Text>

        {replies.map((reply) => (
          <ReplyCard key={reply.id} reply={reply} rules={rules} onChanged={refresh} />
        ))}

        {replies.length < total ? (
          <Button
            variant="secondary"
            loading={more}
            disabled={more}
            onPress={() => void loadMore()}
            testID="talk-replies-more"
          >
            Later replies
          </Button>
        ) : null}

        {box === 'reply' ? (
          <View style={{ gap: theme.space[2] }}>
            <Input
              label="Your reply"
              value={draft}
              onChangeText={setDraft}
              multiline
              numberOfLines={3}
              maxLength={rules.replyMax}
              error={problem?.fields['body']}
              testID="talk-reply-body"
            />
            {problem === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                testID="talk-reply-problem"
                style={{ ...theme.type.bodySm, color: theme.colors.danger }}
              >
                {problem.message}
              </Text>
            )}
            <Button
              onPress={() => void send()}
              loading={busy}
              disabled={busy || draft.trim().length === 0}
              testID="talk-reply-send"
            >
              Post reply
            </Button>
          </View>
        ) : (
          <View style={{ gap: theme.space[2] }}>
            <Text
              testID={`talk-reply-box-${box}`}
              style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            >
              {REPLY_BOX_SENTENCES[box]}
            </Text>
            {box === 'signIn' ? (
              <Button
                variant="secondary"
                onPress={() => router.push(signInRoute(forumThreadPath(threadId)) as never)}
                testID="talk-reply-sign-in"
              >
                Sign in
              </Button>
            ) : null}
          </View>
        )}
      </View>
    </Screen>
  );
}

function Byline({
  author,
  at,
  edited,
}: {
  author: ForumThread['author'];
  at: string;
  edited: string | null;
}) {
  const theme = useTheme();
  const name = author?.displayName ?? 'Somebody without a display name';
  return (
    <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
      {`${name} · ${new Date(at).toLocaleString()}${edited === null ? '' : ' · edited'}`}
    </Text>
  );
}

function ReplyCard({
  reply,
  rules,
  onChanged,
}: {
  reply: ForumReply;
  rules: ForumRules;
  onChanged: () => void;
}) {
  const theme = useTheme();
  const published = reply.status === 'published';
  return (
    <Card variant="glass" testID={`talk-reply-${reply.id}`}>
      <View style={{ gap: theme.space[1] }}>
        <Byline author={reply.author} at={reply.createdAt} edited={reply.editedAt} />
        <Text
          selectable={published}
          style={{
            ...theme.type.bodySm,
            color: published ? theme.colors.foreground : theme.colors.foregroundSubtle,
          }}
        >
          {published ? (reply.body ?? '') : tombstoneBody(reply.status)}
        </Text>
        <PostActions target={{ kind: 'reply', post: reply }} limits={rules} onChanged={onChanged} />
      </View>
    </Card>
  );
}
