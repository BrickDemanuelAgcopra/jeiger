/**
 * The grounded answer — feature map §20 row 2 (`QA-1`; TASK-094g, the twin of
 * the web's `qa-ai-panel.tsx`).
 *
 * **A button, never something the screen fetches**: each press is a model call
 * this deployment pays for, so it runs on the reader's own words and never on
 * open (P83b). `available: false` is six failures collapsed into one — AI off,
 * no prompt, a refusal, too slow, prose, a citation of nothing — and is drawn as
 * "no answer could be put together", pointing at the human answers below,
 * because no reader could act on the difference.
 *
 * **The citations are the point**: each carries the excerpt the model was shown,
 * so the answer can be checked against the words it came from. The prompt's
 * tags (`L1`, `R2`) are not on the wire.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import type { QaAiAnswer } from '@jeiger/contracts';
import { Button, GlassSurface, Icon, Input, useTheme } from '@jeiger/ui-native';

import { askAi } from '@/lib/api/qa';
import { refusalOf } from '@/lib/api/refusal';
import { CITATION_KIND_LABEL, QA_AI_COPY } from '@/lib/qa-copy';

export function QaAiPanel({
  businessId,
  businessName,
  maxLength,
}: {
  businessId: string;
  businessName: string;
  /** `qa.limits.questionMax`, the bound the ask composer uses too. */
  maxLength: number;
}) {
  const theme = useTheme();
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<QaAiAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const ask = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      setAnswer(await askAi(businessId, question));
    } catch (caught) {
      setAnswer(null);
      setProblem(refusalOf(caught, 'No answer could be put together for that.').message);
    } finally {
      setBusy(false);
    }
  };

  const shown = answer !== null && answer.available && answer.answer !== null ? answer : null;

  return (
    <GlassSurface testID="qa-ai">
      <View style={{ gap: theme.space[3] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
          <Icon name="sparkles" size={16} />
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.title, color: theme.colors.foreground }}
          >
            {QA_AI_COPY.title(businessName)}
          </Text>
        </View>
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          {QA_AI_COPY.intro}
        </Text>
        <Input
          label={QA_AI_COPY.label}
          placeholder={QA_AI_COPY.placeholder}
          value={question}
          onChangeText={setQuestion}
          maxLength={maxLength}
          returnKeyType="send"
          onSubmitEditing={() => {
            if (question.trim().length > 0 && !busy) void ask();
          }}
          testID="qa-ai-input"
        />
        {problem === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            testID="qa-ai-problem"
            style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          >
            {problem}
          </Text>
        )}
        <View style={{ flexDirection: 'row' }}>
          <Button
            onPress={() => void ask()}
            loading={busy}
            disabled={busy || question.trim().length === 0}
            testID="qa-ai-submit"
          >
            {QA_AI_COPY.submit}
          </Button>
        </View>

        {answer === null ? null : shown === null ? (
          <Text
            accessibilityLiveRegion="polite"
            testID="qa-ai-unavailable"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          >
            {QA_AI_COPY.unavailable}
          </Text>
        ) : (
          <View style={{ gap: theme.space[2] }} testID="qa-ai-answer">
            <Text
              accessibilityLiveRegion="polite"
              style={{ ...theme.type.body, color: theme.colors.foreground }}
            >
              {shown.answer}
            </Text>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>
              {QA_AI_COPY.sources}
            </Text>
            {shown.citations.map((citation) => (
              <View
                // Unique without an index: one listing source, at most one per row.
                key={`${citation.kind}:${citation.id ?? 'listing'}`}
                style={{
                  borderLeftWidth: 2,
                  borderColor: theme.colors.border,
                  paddingLeft: theme.space[3],
                }}
              >
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                  {CITATION_KIND_LABEL[citation.kind]} · “{citation.excerpt}”
                </Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </GlassSurface>
  );
}
