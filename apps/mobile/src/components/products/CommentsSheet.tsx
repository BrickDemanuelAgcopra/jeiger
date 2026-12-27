/**
 * A product's comments, in a sheet (`HOME-9` on the phone, TASK-304).
 *
 * Every control is drawn from the API's own answer for this viewer —
 * `canComment` for the box, `canReply` / `canDelete` / `canReport` / the like —
 * so nobody meets a button that is bound to be refused. With the
 * `product_comments` flag off the API answers `open: false`, and the sheet says
 * comments are not open yet rather than looking like an empty conversation.
 */

import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { ProductComment, ProductCommentPage } from '@jeiger/contracts';
import { Avatar, Badge, Button, Icon, Input, Select, Sheet, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import {
  commentReportReasons,
  deleteProductComment,
  postProductComment,
  productCommentReplies,
  productComments,
  reportProductComment,
  setProductCommentLike,
  type CommentReportReason,
} from '@/lib/api/product-comments';

const NAMELESS = 'JEIGER member';

export function CommentsSheet({
  productId,
  onClose,
  onTotal,
}: {
  readonly productId: string;
  readonly onClose: () => void;
  /** The count, whenever it is read, for the icon that opened this. */
  readonly onTotal: (total: number) => void;
}) {
  const theme = useTheme();
  const [page, setPage] = useState<ProductCommentPage | null>(null);
  const [replies, setReplies] = useState<Readonly<Record<string, readonly ProductComment[]>>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<ProductComment | null>(null);
  const [reporting, setReporting] = useState<ProductComment | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const next = await productComments(productId);
      setPage(next);
      onTotal(next.total);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [onTotal, productId]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- fetch on open
    void read();
  }, [read]);

  /** Run a write, then show the conversation as the server now has it. */
  const attempt = async (run: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      await run();
    } catch (caught) {
      setNotice(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  const showReplies = async (commentId: string): Promise<void> => {
    const items = await productCommentReplies(commentId);
    setReplies((current) => ({ ...current, [commentId]: items }));
  };

  const send = (): Promise<void> =>
    attempt(async () => {
      const parent = replyTo;
      await postProductComment(productId, text.trim(), parent?.id);
      setText('');
      setReplyTo(null);
      await read();
      if (parent !== null) await showReplies(parent.id);
    });

  const refresh = async (comment: ProductComment): Promise<void> => {
    await read();
    if (comment.parentId !== null) await showReplies(comment.parentId);
  };

  const rows = (items: readonly ProductComment[]) =>
    items.map((comment) => (
      <View key={comment.id} style={{ gap: theme.space[3] }}>
        <CommentRow
          comment={comment}
          busy={busy}
          onLike={() =>
            void attempt(async () => {
              await setProductCommentLike(comment.id, !comment.likedByViewer);
              await refresh(comment);
            })
          }
          onReply={() => setReplyTo(comment)}
          onDelete={() =>
            void attempt(async () => {
              await deleteProductComment(comment.id);
              await refresh(comment);
            })
          }
          onReport={() => setReporting(comment)}
        />
        {comment.replyCount === 0 ? null : replies[comment.id] === undefined ? (
          <View style={{ paddingLeft: theme.space[10], alignItems: 'flex-start' }}>
            <Button
              variant="ghost"
              size="sm"
              onPress={() => void attempt(() => showReplies(comment.id))}
              testID={`comment-replies-${comment.id}`}
            >
              {comment.replyCount === 1 ? 'View 1 reply' : `View ${comment.replyCount} replies`}
            </Button>
          </View>
        ) : (
          <View style={{ paddingLeft: theme.space[10], gap: theme.space[3] }}>
            {rows(replies[comment.id] ?? [])}
          </View>
        )}
      </View>
    ));

  return (
    <Sheet
      open
      onClose={onClose}
      title={page === null || page.total === 0 ? 'Comments' : `Comments · ${page.total}`}
      testID="product-comments"
    >
      {error !== null ? (
        <ErrorState message={error} onRetry={() => void read()} />
      ) : page === null ? (
        <Loading />
      ) : !page.open ? (
        <EmptyState
          icon="message-circle"
          title="Comments aren’t open yet"
          message="You’ll be able to ask questions and share what you think here soon."
          testID="product-comments-closed"
        />
      ) : reporting !== null ? (
        <ReportForm
          comment={reporting}
          onDone={(message) => {
            setReporting(null);
            setNotice(message);
          }}
        />
      ) : (
        <>
          {page.items.length === 0 ? (
            <EmptyState
              icon="message-circle"
              title="No comments yet"
              message="Ask a question or share what you think."
            />
          ) : (
            rows(page.items)
          )}

          {page.canComment ? (
            <View style={{ gap: theme.space[2] }}>
              {replyTo === null ? null : (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
                  <Text
                    style={{
                      ...theme.type.caption,
                      color: theme.colors.foregroundMuted,
                      flex: 1,
                    }}
                  >
                    Replying to {replyTo.author?.displayName ?? NAMELESS}
                  </Text>
                  <Button variant="ghost" size="sm" onPress={() => setReplyTo(null)}>
                    Cancel
                  </Button>
                </View>
              )}
              <Input
                label={replyTo === null ? 'Add a comment' : 'Add a reply'}
                value={text}
                onChangeText={setText}
                multiline
                maxLength={page.maxLength}
                testID="product-comment-text"
              />
              <Button
                onPress={() => void send()}
                loading={busy}
                disabled={busy || text.trim() === ''}
                testID="product-comment-send"
              >
                Post
              </Button>
            </View>
          ) : (
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              Sign in to add a comment.
            </Text>
          )}
        </>
      )}

      {notice === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          testID="product-comments-notice"
        >
          {notice}
        </Text>
      )}
    </Sheet>
  );
}

function CommentRow({
  comment,
  busy,
  onLike,
  onReply,
  onDelete,
  onReport,
}: {
  readonly comment: ProductComment;
  readonly busy: boolean;
  readonly onLike: () => void;
  readonly onReply: () => void;
  readonly onDelete: () => void;
  readonly onReport: () => void;
}) {
  const theme = useTheme();
  const name = comment.author?.displayName ?? NAMELESS;
  const removed = comment.body === null;

  const action = (label: string, onPress: () => void, id: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} ${name}’s comment`}
      disabled={busy}
      hitSlop={theme.space[3]}
      onPress={onPress}
      testID={`comment-${id}-${comment.id}`}
    >
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ flexDirection: 'row', gap: theme.space[3] }} testID={`comment-${comment.id}`}>
      <Avatar name={name} size="sm" />
      <View style={{ flex: 1, gap: theme.space[1] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Text
            style={{
              ...theme.type.bodySm,
              fontFamily: theme.fonts.body.semibold,
              color: theme.colors.foreground,
            }}
          >
            {name}
          </Text>
          {comment.byOwner ? <Badge size="sm">Business</Badge> : null}
        </View>
        <Text
          selectable
          style={{
            ...theme.type.bodySm,
            color: removed ? theme.colors.foregroundSubtle : theme.colors.foreground,
          }}
        >
          {comment.body ?? 'This comment was removed.'}
        </Text>
        {removed ? null : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[5] }}>
            {comment.canReply ? action('Reply', onReply, 'reply') : null}
            {comment.canDelete ? action('Delete', onDelete, 'delete') : null}
            {comment.canReport ? action('Report', onReport, 'report') : null}
          </View>
        )}
      </View>
      {removed ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${comment.likedByViewer ? 'Unlike' : 'Like'} ${name}’s comment, ${comment.likeCount}`}
          accessibilityState={{ selected: comment.likedByViewer }}
          disabled={busy}
          hitSlop={theme.space[3]}
          onPress={onLike}
          testID={`comment-like-${comment.id}`}
          style={{ alignItems: 'center' }}
        >
          <Icon
            name="heart"
            size={theme.space[4]}
            color={comment.likedByViewer ? theme.colors.brand : theme.colors.foregroundMuted}
            fill={comment.likedByViewer ? theme.colors.brand : 'none'}
          />
          {comment.likeCount === 0 ? null : (
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
              {comment.likeCount}
            </Text>
          )}
        </Pressable>
      )}
    </View>
  );
}

function ReportForm({
  comment,
  onDone,
}: {
  readonly comment: ProductComment;
  readonly onDone: (message: string | null) => void;
}) {
  const theme = useTheme();
  const [reasons, setReasons] = useState<readonly CommentReportReason[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      const list = await commentReportReasons();
      if (!live) return;
      setReasons(list);
      setChosen(list[0]?.key ?? '');
    };
    void read();
    return () => {
      live = false;
    };
  }, []);

  const list = reasons ?? [];
  // No list means the note alone files the report, as Talk's report does.
  const needsNote =
    list.length === 0 || list.find((reason) => reason.key === chosen)?.requiresNote === true;

  const send = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await reportProductComment(comment.id, list.length === 0 ? 'other' : chosen, note);
      onDone('Thanks — our Trust & Safety team will look at it.');
    } catch (caught) {
      setProblem(describeError(caught));
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[3] }} testID="comment-report-form">
      {list.length === 0 ? null : (
        <Select
          label="Why are you reporting it?"
          options={list.map((reason) => ({ value: reason.key, label: reason.label }))}
          value={chosen}
          onChange={setChosen}
        />
      )}
      <Input
        label={needsNote ? 'Tell us more' : 'Tell us more (optional)'}
        value={note}
        onChangeText={setNote}
        multiline
        testID="comment-report-note"
      />
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
        >
          {problem}
        </Text>
      )}
      <Button
        onPress={() => void send()}
        loading={busy}
        disabled={busy || reasons === null || (needsNote && note.trim() === '')}
        testID="comment-report-send"
      >
        Send report
      </Button>
      <Button variant="ghost" onPress={() => onDone(null)}>
        Cancel
      </Button>
    </View>
  );
}
