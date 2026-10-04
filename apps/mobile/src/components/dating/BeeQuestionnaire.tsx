/**
 * Bee's questionnaire on the phone (TASK-105e · `DATE-7`; PRD §12 q1082). The
 * web's `BeeQuestionnaire`, natively.
 *
 * Every question is a choice — one option (`Radio`), any options (a
 * `Checkbox` each), or a point on the 1–5 scale (`Radio` over the points, with
 * the hint as the group's description) — so nothing here is free text. Each
 * question is one block whose prompt is a header and whose controls carry the
 * question in their accessible name.
 *
 * ## The draft is the screen's, so a refusal keeps every pick
 *
 * The picks are state (`beeDraftOf` from the saved answers); a save sends
 * `beeAnswersOfDraft` — the questions' order, nothing-picked left out — and a
 * refusal of `answers.N` lands on the N-th question **sent**
 * (`beeErrorsByQuestion`). Questions can be saved a few at a time; a required
 * one left empty is named above the button, and the API keeps whatever was
 * saved before.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  beeAnswersOfDraft,
  beeDraftOf,
  beeErrorsByQuestion,
  beeText,
  beeUnansweredRequired,
  detailFieldErrorsOf,
  type BeeAnswer,
  type BeeDraftValue,
  type BeeHome,
  type BeeQuestionView,
} from '@jeiger/contracts';
import { Button, Checkbox, Radio, useTheme } from '@jeiger/ui-native';

import { ApiError } from '@/lib/api/client';
import { refusalOf } from '@/lib/api/refusal';
import { BEE_COPY } from '@/lib/bee-copy';

const COPY = BEE_COPY.questionnaire;

export interface BeeQuestionnaireProps {
  readonly questions: readonly BeeQuestionView[];
  readonly answers: readonly BeeAnswer[];
  readonly locale: string;
  /** Sends the answers; resolves with the home as it now reads. */
  readonly save: (answers: readonly BeeAnswer[]) => Promise<BeeHome>;
  /** Called with the saved home, so the screen redraws from the API's answer. */
  readonly onSaved: (home: BeeHome) => void;
}

type Outcome =
  | { readonly kind: 'saved' }
  | {
      readonly kind: 'refused';
      readonly message: string;
      readonly byQuestion: Record<string, string>;
    }
  | null;

export function BeeQuestionnaire({
  questions,
  answers,
  locale,
  save,
  onSaved,
}: BeeQuestionnaireProps) {
  const theme = useTheme();
  const [draft, setDraft] = useState(() => beeDraftOf(questions, answers));
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);

  const set = (key: string, value: BeeDraftValue): void => {
    setDraft((previous) => ({ ...previous, [key]: value }));
  };
  const missing = beeUnansweredRequired(questions, draft);
  const errors = outcome?.kind === 'refused' ? outcome.byQuestion : {};

  const submit = async (): Promise<void> => {
    const sent = beeAnswersOfDraft(questions, draft);
    if (sent.length === 0) {
      setOutcome({ kind: 'refused', message: COPY.nothingPicked, byQuestion: {} });
      return;
    }
    setSaving(true);
    try {
      const home = await save(sent);
      setOutcome({ kind: 'saved' });
      onSaved(home);
    } catch (caught) {
      // The validator's list and the service's own (`details.fieldErrors`,
      // `field` → `path`) both name answers by position in the list sent.
      const fieldErrors =
        caught instanceof ApiError
          ? [...caught.fieldErrors, ...detailFieldErrorsOf(caught.envelope.details)]
          : [];
      const byQuestion = { ...beeErrorsByQuestion(fieldErrors, sent) };
      setOutcome({
        kind: 'refused',
        message:
          caught instanceof ApiError ? refusalOf(caught, COPY.refused).message : COPY.unreadable,
        byQuestion,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ gap: theme.space[4] }} testID="bee-questionnaire">
      {questions.map((question) => {
        const value = draft[question.key] ?? null;
        const picked = Array.isArray(value) ? (value as readonly string[]) : [];
        const prompt = beeText(question.prompt, locale);
        const label = `${prompt} (${question.required ? COPY.required : COPY.optional})`;
        const error = errors[question.key];

        return (
          <View
            key={question.key}
            style={{
              gap: theme.space[2],
              padding: theme.space[3],
              borderRadius: theme.radius.card,
              borderWidth: 1,
              borderColor: error === undefined ? theme.colors.border : theme.colors.danger,
            }}
            testID={`bee-question-${question.key}`}
          >
            <Text
              accessibilityRole="header"
              style={{ ...theme.type.label, color: theme.colors.foreground }}
            >
              {label}
            </Text>

            {question.scale !== null ? (
              <>
                <Radio
                  label={label}
                  options={scalePoints(question.scale).map((point) => ({
                    value: String(point),
                    label: String(point),
                  }))}
                  value={typeof value === 'number' ? String(value) : undefined}
                  onChange={(point) => {
                    set(question.key, Number(point));
                  }}
                  testID={`bee-scale-${question.key}`}
                />
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                  {COPY.scaleHint(question.scale.min, question.scale.max)}
                </Text>
              </>
            ) : question.kind === 'multi' ? (
              question.options.map((option) => (
                <Checkbox
                  key={option.key}
                  label={beeText(option.labels, locale)}
                  description={prompt}
                  checked={picked.includes(option.key)}
                  onChange={(checked) => {
                    const next = checked
                      ? [...picked, option.key]
                      : picked.filter((key) => key !== option.key);
                    set(question.key, next.length === 0 ? null : next);
                  }}
                  testID={`bee-option-${question.key}-${option.key}`}
                />
              ))
            ) : (
              <Radio
                label={label}
                options={question.options.map((option) => ({
                  value: option.key,
                  label: beeText(option.labels, locale),
                }))}
                value={picked[0]}
                onChange={(key) => {
                  set(question.key, [key]);
                }}
                testID={`bee-single-${question.key}`}
              />
            )}

            {error === undefined ? null : (
              <Text
                accessibilityRole="alert"
                style={{ ...theme.type.bodySm, color: theme.colors.danger }}
                testID={`bee-error-${question.key}`}
              >
                {error}
              </Text>
            )}
          </View>
        );
      })}

      {missing.length === 0 ? null : (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }} testID="bee-missing">
          {COPY.missing(missing.length)}
        </Text>
      )}
      {outcome === null ? null : (
        <Text
          accessibilityRole={outcome.kind === 'refused' ? 'alert' : 'text'}
          accessibilityLiveRegion="polite"
          style={{
            ...theme.type.bodySm,
            color: outcome.kind === 'refused' ? theme.colors.danger : theme.colors.foreground,
          }}
          testID={outcome.kind === 'refused' ? 'bee-save-refused' : 'bee-saved'}
        >
          {outcome.kind === 'refused'
            ? [outcome.message, outcome.byQuestion[''] ?? null]
                .filter((part) => part !== null)
                .join(' ')
            : COPY.saved}
        </Text>
      )}

      <Button loading={saving} disabled={saving} onPress={() => void submit()} testID="bee-save">
        {COPY.save}
      </Button>
    </View>
  );
}

function scalePoints(scale: { readonly min: number; readonly max: number }): number[] {
  const points: number[] = [];
  for (let point = scale.min; point <= scale.max; point += 1) points.push(point);
  return points;
}
