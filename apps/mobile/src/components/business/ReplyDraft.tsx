/**
 * "Draft a reply with AI", beside a reply box (TASK-333 · `INB-2`, `AI-1`).
 *
 * A press asks for one draft and hands the box's new text to the screen. It
 * sends nothing and there is no route that would: the screen's own Send or Post
 * reply is the approval, pressed by a person who has read the words.
 *
 * A draft is asked for by a press only, never on mount: asking spends a model
 * call, and a screen that asked on opening would draft for threads nobody
 * meant to answer.
 *
 * Words already typed are never replaced (`replyBoxWithDraft`): the draft goes
 * below them. Only an empty box, or one still holding the last draft
 * untouched, takes the new draft whole.
 */

import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { replyBoxWithDraft } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { Notice } from '@/components/business/parts';
import { refusalOf } from '@/lib/api/refusal';
import {
  DRAFT_BUTTON,
  DRAFT_TOO_LONG,
  NO_DRAFT,
  draftRefusal,
  type DraftWords,
} from '@/lib/business/draft-copy';

interface Outcome {
  readonly tone: 'danger' | 'success';
  readonly message: string;
}

export function ReplyDraft({
  ask,
  current,
  onDraft,
  words,
  limit,
  disabled = false,
  testID,
}: {
  /** One draft from the API, or `null` when none is available. Throws a refusal. */
  readonly ask: () => Promise<string | null>;
  /** What the reply box holds now. */
  readonly current: string;
  /** The reply box's new text. Nothing is sent. */
  readonly onDraft: (text: string) => void;
  readonly words: DraftWords;
  /** The most the reply box takes, where it has a ceiling. */
  readonly limit?: number;
  readonly disabled?: boolean;
  readonly testID: string;
}) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Two presses in one frame both see `busy` false; the second would be a second model call.
  const asking = useRef(false);
  const mounted = useRef(true);
  /** The last draft put in the box: asking again replaces it only while it is untouched. */
  const last = useRef<string | null>(null);
  // The box as it is when the answer lands, not as it was at the press.
  const box = useRef(current);
  useEffect(() => {
    box.current = current;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const place = (draft: string): Outcome => {
    const next = replyBoxWithDraft(box.current, draft, last.current);
    if (limit !== undefined && next.length > limit) {
      return { tone: 'danger', message: DRAFT_TOO_LONG };
    }
    last.current = draft;
    onDraft(next);
    return { tone: 'success', message: words.ready };
  };

  const press = async (): Promise<void> => {
    if (asking.current) return;
    asking.current = true;
    setBusy(true);
    setOutcome(null);
    let result: Outcome | null = null;
    try {
      const draft = await ask();
      // A box closed while the model thought takes nothing.
      if (mounted.current) {
        result = draft === null ? { tone: 'danger', message: NO_DRAFT } : place(draft);
      }
    } catch (caught) {
      result = { tone: 'danger', message: draftRefusal(refusalOf(caught, NO_DRAFT)) };
    }
    asking.current = false;
    if (!mounted.current) return;
    setBusy(false);
    setOutcome(result);
  };

  return (
    <View style={{ alignItems: 'flex-start', gap: theme.space[1] }}>
      <Button
        size="sm"
        variant="secondary"
        loading={busy}
        disabled={disabled}
        onPress={() => void press()}
        testID={testID}
      >
        {DRAFT_BUTTON}
      </Button>
      {outcome === null ? (
        <Text
          style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
          testID={`${testID}-hint`}
        >
          {busy ? 'Writing a draft…' : words.hint}
        </Text>
      ) : (
        <Notice message={outcome.message} tone={outcome.tone} testID={`${testID}-outcome`} />
      )}
    </View>
  );
}
