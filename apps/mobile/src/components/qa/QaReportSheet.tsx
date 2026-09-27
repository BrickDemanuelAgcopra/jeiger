/**
 * Reporting a question or an answer to Trust & Safety (§20, PRD §12 q558;
 * TASK-094g, the twin of the web's `qa-report-form.tsx`).
 *
 * There is **no business-side queue**: a question is *about* the listing, so the
 * listing is not the one reading complaints about it, and the sentence under
 * the form says so. `report_reasons` ships empty, so the reason picker appears
 * only when there is something to choose and the note alone files `other`
 * otherwise — `forumReportNoteRequired` is the rule both report forms share.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { forumReportNoteRequired } from '@jeiger/contracts';
import { Button, Input, Select, Sheet, useTheme } from '@jeiger/ui-native';

import { qaReportReasons, reportQaPost, type QaReportReason } from '@/lib/api/qa';
import { refusalOf } from '@/lib/api/refusal';
import { QA_REPORT_COPY } from '@/lib/qa-copy';

export function QaReportSheet({
  kind,
  postId,
  onClose,
}: {
  kind: 'question' | 'answer';
  postId: string;
  onClose: () => void;
}) {
  const theme = useTheme();
  const [reasons, setReasons] = useState<readonly QaReportReason[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filed, setFiled] = useState(false);

  // Read once, when the sheet opens — the fetch-on-mount pattern.
  // oxlint-disable-next-line set-state-in-effect
  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      const list = await qaReportReasons();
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
      await reportQaPost(kind, postId, { reason: list.length === 0 ? 'other' : chosen, note });
      setFiled(true);
    } catch (caught) {
      setProblem(refusalOf(caught, 'That report could not be filed.').message);
    } finally {
      setBusy(false);
    }
  }, [chosen, kind, list.length, note, postId]);

  return (
    <Sheet open onClose={onClose} title={QA_REPORT_COPY.title[kind]} testID="qa-report-sheet">
      {filed ? (
        <Text
          accessibilityLiveRegion="polite"
          testID="qa-report-filed"
          style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
        >
          {QA_REPORT_COPY.filed}
        </Text>
      ) : (
        <View style={{ gap: theme.space[3] }}>
          {list.length === 0 ? null : (
            <Select
              label={QA_REPORT_COPY.reason}
              options={list.map((reason) => ({ value: reason.key, label: reason.label }))}
              value={chosen}
              onChange={setChosen}
              testID="qa-report-reason"
            />
          )}
          <Input
            label={requiresNote ? QA_REPORT_COPY.note : QA_REPORT_COPY.noteOptional}
            value={note}
            onChangeText={setNote}
            multiline
            numberOfLines={3}
            maxLength={2_000}
            testID="qa-report-note"
          />
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {QA_REPORT_COPY.goesToTrustAndSafety}
          </Text>
          {problem === null ? null : (
            <Text
              accessibilityLiveRegion="polite"
              testID="qa-report-problem"
              style={{ ...theme.type.bodySm, color: theme.colors.danger }}
            >
              {problem}
            </Text>
          )}
          <Button
            onPress={() => void send()}
            loading={busy}
            disabled={busy || reasons === null || (requiresNote && note.trim().length === 0)}
            testID="qa-report-send"
          >
            {QA_REPORT_COPY.submit}
          </Button>
        </View>
      )}
    </Sheet>
  );
}
