/**
 * Asking a listing a question, or answering one (`QA-1`; TASK-094g).
 *
 * The length bound is **the owner's** (`GET …/qa/rules`: `qa.limits.questionMax`
 * / `answerMax`, region-scoped rows far below the wire ceilings), never the
 * contracts ceiling — a form bounded by the ceiling would accept twice what the
 * API takes and turn a typed paragraph into a 400 (P83d's rule).
 *
 * A phone form has no `<form action>` to reset it, so a refusal keeps every
 * word somebody wrote (P88g); only a stored write clears the field. The daily
 * allowance's 429 and the category's 403 arrive with their own sentence, shown
 * as they come — §29 sells no Q&A tier, so there is nothing to upgrade to.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { answerQuestion, askQuestion } from '@/lib/api/qa';
import { refusalOf } from '@/lib/api/refusal';
import { QA_COPY, charactersLeft } from '@/lib/qa-copy';

export function QaComposer({
  mode,
  subjectId,
  maxLength,
  onSaved,
}: {
  mode: 'ask' | 'answer';
  /** The listing's id to ask, or the question's id to answer. */
  subjectId: string;
  maxLength: number;
  onSaved: () => Promise<void>;
}) {
  const theme = useTheme();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const trimmed = body.trim();
  const id = mode === 'ask' ? 'qa-ask' : `qa-answer-${subjectId}`;

  const send = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      if (mode === 'ask') await askQuestion(subjectId, trimmed);
      else await answerQuestion(subjectId, trimmed);
      setBody('');
      await onSaved();
    } catch (caught) {
      setProblem(
        refusalOf(
          caught,
          mode === 'ask' ? 'That question could not be asked.' : 'That answer could not be saved.',
        ).message,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }}>
      <Input
        label={mode === 'ask' ? QA_COPY.askLabel : QA_COPY.answerLabel}
        placeholder={mode === 'ask' ? QA_COPY.askPlaceholder : QA_COPY.answerPlaceholder}
        value={body}
        onChangeText={setBody}
        maxLength={maxLength}
        multiline
        numberOfLines={3}
        hint={charactersLeft(Math.max(0, maxLength - body.length))}
        testID={`${id}-input`}
      />
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          testID={`${id}-problem`}
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
        >
          {problem}
        </Text>
      )}
      <View style={{ flexDirection: 'row' }}>
        <Button
          onPress={() => void send()}
          loading={busy}
          disabled={busy || trimmed.length === 0}
          testID={`${id}-submit`}
        >
          {mode === 'ask' ? QA_COPY.askSubmit : QA_COPY.answerSubmit}
        </Button>
      </View>
    </View>
  );
}
