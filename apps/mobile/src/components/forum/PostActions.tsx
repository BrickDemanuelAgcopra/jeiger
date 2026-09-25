/**
 * The controls under one Talk post — edit, withdraw, report (P88g · `SOC-4`;
 * the web's `forum-forms.tsx`, P88e).
 *
 * Each is drawn **only where the API said yes for this viewer** (`canEdit`,
 * `canDelete`, `canReport` on the post), so a reader never meets a button that
 * answers 403. Editing, withdrawing and reporting stay drawn while
 * `talk_forum` is off: the flag stops new posts only (ADR-113).
 *
 * Every form lives in a `Sheet` that keeps its own fields in state, so a
 * refusal (a spent allowance, a length the operator lowered) leaves what the
 * person typed exactly where it was — the phone has no `<form action>` to reset
 * it, but a sheet that closed on failure would lose it just the same.
 *
 * ## Withdrawing
 *
 * A reply is **deleted**; a thread stays as a tombstone if **any** reply row
 * exists, so "has replies" is the replies read's `total` (which counts
 * tombstones), never the thread's published-only `replyCount` (P88e).
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { forumReportNoteRequired, type ForumReply, type ForumThread } from '@jeiger/contracts';
import { Button, Input, Select, Sheet, useTheme } from '@jeiger/ui-native';

import {
  editReply,
  editThread,
  forumReportReasons,
  reportPost,
  withdrawReply,
  withdrawThread,
  type ForumPostKind,
  type ForumReportReason,
} from '@/lib/api/forum';
import { REPORT_COPY, forumProblemOf, type ForumProblem } from '@/lib/forum-copy';

type Post =
  | { readonly kind: 'thread'; readonly post: ForumThread; readonly hasReplies: boolean }
  | { readonly kind: 'reply'; readonly post: ForumReply };

type Open = 'edit' | 'withdraw' | 'report' | null;

export interface PostActionsProps {
  readonly target: Post;
  /** The lengths the operator configured for this city (`GET /forum/rules`). */
  readonly limits: {
    readonly titleMax: number;
    readonly bodyMax: number;
    readonly replyMax: number;
  };
  /** After an edit or a reply's withdrawal: re-read the thread. */
  readonly onChanged: () => void;
  /** After a thread's withdrawal: leave for the board. */
  readonly onWithdrawn?: () => void;
}

export function PostActions({ target, limits, onChanged, onWithdrawn }: PostActionsProps) {
  const theme = useTheme();
  const [open, setOpen] = useState<Open>(null);
  const { post, kind } = target;
  const id = `${kind}-${post.id}`;

  if (!post.canEdit && !post.canDelete && !post.canReport) return null;

  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
      {post.canEdit ? (
        <Button size="sm" variant="ghost" onPress={() => setOpen('edit')} testID={`${id}-edit`}>
          Edit
        </Button>
      ) : null}
      {post.canDelete ? (
        <Button
          size="sm"
          variant="ghost"
          onPress={() => setOpen('withdraw')}
          testID={`${id}-withdraw`}
        >
          Withdraw
        </Button>
      ) : null}
      {post.canReport ? (
        <Button size="sm" variant="ghost" onPress={() => setOpen('report')} testID={`${id}-report`}>
          Report
        </Button>
      ) : null}

      {open === 'edit' ? (
        <EditSheet
          target={target}
          limits={limits}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            onChanged();
          }}
        />
      ) : null}
      {open === 'withdraw' ? (
        <WithdrawSheet
          target={target}
          onClose={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            if (kind === 'thread') onWithdrawn?.();
            else onChanged();
          }}
        />
      ) : null}
      {open === 'report' ? (
        <ReportSheet kind={kind} postId={post.id} onClose={() => setOpen(null)} />
      ) : null}
    </View>
  );
}

function ProblemText({ problem, testID }: { problem: ForumProblem | null; testID: string }) {
  const theme = useTheme();
  if (problem === null) return null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      testID={testID}
      style={{ ...theme.type.bodySm, color: theme.colors.danger }}
    >
      {problem.message}
    </Text>
  );
}

/* ------------------------------------------------------------------- edit */

function EditSheet({
  target,
  limits,
  onClose,
  onSaved,
}: {
  target: Post;
  limits: PostActionsProps['limits'];
  onClose: () => void;
  onSaved: () => void;
}) {
  const theme = useTheme();
  const thread = target.kind === 'thread' ? target.post : null;
  const [title, setTitle] = useState(thread?.title ?? '');
  const [body, setBody] = useState(target.post.body ?? '');
  const [problem, setProblem] = useState<ForumProblem | null>(null);
  const [busy, setBusy] = useState(false);

  const save = useCallback(async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      if (target.kind === 'thread') {
        await editThread(target.post.id, { title: title.trim(), body: body.trim() });
      } else {
        await editReply(target.post.id, body.trim());
      }
      onSaved();
    } catch (caught) {
      setProblem(forumProblemOf(caught, 'That could not be saved.', new Date()));
    } finally {
      setBusy(false);
    }
  }, [body, onSaved, target, title]);

  const bodyMax = target.kind === 'thread' ? limits.bodyMax : limits.replyMax;

  return (
    <Sheet
      open
      onClose={onClose}
      title={target.kind === 'thread' ? 'Edit this thread' : 'Edit this reply'}
      testID="forum-edit-sheet"
    >
      <View style={{ gap: theme.space[3] }}>
        {thread === null ? null : (
          <Input
            label="Title"
            value={title}
            onChangeText={setTitle}
            maxLength={limits.titleMax}
            error={problem?.fields['title']}
            testID="forum-edit-title"
          />
        )}
        <Input
          label="Text"
          value={body}
          onChangeText={setBody}
          multiline
          numberOfLines={5}
          maxLength={bodyMax}
          error={problem?.fields['body']}
          testID="forum-edit-body"
        />
        <ProblemText problem={problem} testID="forum-edit-problem" />
        <Button
          onPress={() => void save()}
          loading={busy}
          disabled={busy || body.trim().length === 0 || (thread !== null && title.trim() === '')}
          testID="forum-edit-save"
        >
          Save changes
        </Button>
      </View>
    </Sheet>
  );
}

/* --------------------------------------------------------------- withdraw */

function WithdrawSheet({
  target,
  onClose,
  onDone,
}: {
  target: Post;
  onClose: () => void;
  onDone: () => void;
}) {
  const theme = useTheme();
  const [problem, setProblem] = useState<ForumProblem | null>(null);
  const [busy, setBusy] = useState(false);

  const withdraw = useCallback(async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      if (target.kind === 'thread') await withdrawThread(target.post.id);
      else await withdrawReply(target.post.id);
      onDone();
    } catch (caught) {
      setProblem(forumProblemOf(caught, 'That could not be withdrawn.', new Date()));
    } finally {
      setBusy(false);
    }
  }, [onDone, target]);

  const explain =
    target.kind === 'reply'
      ? 'Your reply will be gone.'
      : target.hasReplies
        ? 'Its title and text will be gone. Its page stays, so the replies can still be read.'
        : 'Nobody has replied, so the thread will be gone.';

  return (
    <Sheet
      open
      onClose={onClose}
      title={target.kind === 'thread' ? 'Withdraw this thread' : 'Withdraw this reply'}
      description={explain}
      testID="forum-withdraw-sheet"
    >
      <View style={{ gap: theme.space[3] }}>
        <ProblemText problem={problem} testID="forum-withdraw-problem" />
        <Button
          variant="danger"
          onPress={() => void withdraw()}
          loading={busy}
          disabled={busy}
          testID="forum-withdraw-confirm"
        >
          {target.kind === 'thread' ? 'Withdraw thread' : 'Withdraw reply'}
        </Button>
      </View>
    </Sheet>
  );
}

/* ----------------------------------------------------------------- report */

function ReportSheet({
  kind,
  postId,
  onClose,
}: {
  kind: ForumPostKind;
  postId: string;
  onClose: () => void;
}) {
  const theme = useTheme();
  const [reasons, setReasons] = useState<readonly ForumReportReason[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<ForumProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const [filed, setFiled] = useState(false);

  // Read once, when the sheet opens: `report_reasons` ships empty, and the
  // note alone files the report then.
  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      const list = await forumReportReasons();
      if (!live) return;
      setReasons(list);
      setChosen(list[0]?.key ?? '');
    };
    void load();
    return () => {
      live = false;
    };
  }, []);

  const list = reasons ?? [];
  const requiresNote = forumReportNoteRequired(list, chosen);

  const send = useCallback(async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await reportPost(kind, postId, {
        reason: list.length === 0 ? 'other' : chosen,
        note,
      });
      setFiled(true);
    } catch (caught) {
      setProblem(forumProblemOf(caught, 'That report could not be filed.', new Date()));
    } finally {
      setBusy(false);
    }
  }, [chosen, kind, list.length, note, postId]);

  return (
    <Sheet
      open
      onClose={onClose}
      title={kind === 'thread' ? 'Report this thread' : 'Report this reply'}
      testID="forum-report-sheet"
    >
      {filed ? (
        <Text
          accessibilityLiveRegion="polite"
          testID="forum-report-filed"
          style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
        >
          {REPORT_COPY.filed}
        </Text>
      ) : (
        <View style={{ gap: theme.space[3] }}>
          {list.length === 0 ? null : (
            <Select
              label="Reason"
              options={list.map((reason) => ({ value: reason.key, label: reason.label }))}
              value={chosen}
              onChange={setChosen}
              testID="forum-report-reason"
            />
          )}
          <Input
            label={requiresNote ? REPORT_COPY.note : REPORT_COPY.noteOptional}
            value={note}
            onChangeText={setNote}
            multiline
            numberOfLines={3}
            maxLength={2_000}
            testID="forum-report-note"
          />
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {REPORT_COPY.goesToTrustAndSafety}
          </Text>
          <ProblemText problem={problem} testID="forum-report-problem" />
          <Button
            onPress={() => void send()}
            loading={busy}
            disabled={busy || reasons === null || (requiresNote && note.trim().length === 0)}
            testID="forum-report-send"
          >
            Send report
          </Button>
        </View>
      )}
    </Sheet>
  );
}
