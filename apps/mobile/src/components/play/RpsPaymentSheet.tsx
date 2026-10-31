/**
 * TASK-211b · `RPS-5` (PRD §12 q1335 D1, q1338): the phone's "will you pay?"
 * pop-up after a Rock-Paper-Scissors match — the web's `RpsPaymentDialog`.
 *
 * The match is for fun, so its result is a suggestion: nothing is charged until
 * the person asked says Yes. What this shows comes whole from
 * `GET /events/:id/rps/payment` — the phone never works out who lost:
 *
 * | stage | kind | who sees it | what it offers |
 * |---|---|---|---|
 * | `asked` | `result` | the loser | Yes, I'll pay · No · Cancel the date |
 * | `choosing` | — | the loser, after a No | a split (100/0 … 50/50) · Cancel the date |
 * | `asked` | `split` | the winner | the loser's split: Yes · No |
 * | `asked` | `fallback` | both, after an outage | an equal split: Yes · No |
 * | `waiting` | — | the other person | a quiet line, not a modal |
 *
 * It is the kit's `Sheet`, which slides up (an animated modal), traps the
 * screen reader and has three ways out. Closing it answers nothing: a button
 * stays on the screen to open it again, and an unanswered question expires on
 * its own with no charge.
 *
 * ## One key per decision
 *
 * A Yes is what lets settlement charge a card, so each press carries an
 * `Idempotency-Key` held for the screen's life (`useIdempotencyKey`): a retry of
 * the same press replays it. `round` moves on after every answer the API took,
 * because the same press can be a new decision later — the loser proposing 70
 * again after the winner said No to 70.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import type { RpsPaymentView } from '@jeiger/contracts';
import { Button, Radio, Sheet, useTheme } from '@jeiger/ui-native';

import { describeError } from '@/lib/api/describe';
import { useIdempotencyKey } from '@/lib/api/idempotency';
import { answerRpsPayment, type RpsPaymentPress } from '@/lib/api/rps-payment';
import {
  RPS_PAYMENT_COPY,
  fill,
  rpsPaymentLanguage,
  rpsPaymentWords,
  type RpsPaymentLanguage,
} from '@/lib/rps-payment-copy';

export interface RpsPaymentSheetProps {
  readonly view: RpsPaymentView;
  /**
   * The view after an answer, or `null` when the API said the moment had
   * passed (409) — re-read the view then.
   */
  readonly onChanged: (next: RpsPaymentView | null) => void;
  /** Keep the modal shut while another one is up (the match's result sheet). */
  readonly suppressed?: boolean;
  /** Test seam; the device's language otherwise. */
  readonly language?: RpsPaymentLanguage;
}

export function RpsPaymentSheet({
  view,
  onChanged,
  suppressed = false,
  language,
}: RpsPaymentSheetProps) {
  const theme = useTheme();
  const copy = RPS_PAYMENT_COPY[language ?? rpsPaymentLanguage()];
  const keyFor = useIdempotencyKey();

  const [open, setOpen] = useState(true);
  const [round, setRound] = useState(0);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The pick belongs to the list it was made from; a new list starts on its first step.
  const steps = view.splitSteps.join(',');
  const [picked, setPicked] = useState<{ readonly steps: string; readonly pct: number } | null>(
    null,
  );
  const loserPct =
    picked !== null && picked.steps === steps ? picked.pct : (view.splitSteps[0] ?? 100);

  if (view.stage === 'none') return null;
  if (view.stage === 'waiting') {
    return (
      <Text
        accessibilityLiveRegion="polite"
        testID="rps-payment-waiting"
        style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
      >
        {copy.waiting}
      </Text>
    );
  }

  const words = rpsPaymentWords(view, copy);

  const press = async (answer: RpsPaymentPress): Promise<void> => {
    const target = `${answer.answer}:${answer.answer === 'split' ? String(answer.loserPct) : ''}:${String(round)}`;
    setPending(true);
    setProblem(null);
    try {
      const next = await answerRpsPayment(view.eventId, answer, keyFor(target));
      setRound((current) => current + 1);
      onChanged(next);
    } catch (caught) {
      // The sheet stays open on a refusal, with the API's own sentence.
      setProblem(describeError(caught));
    } finally {
      setPending(false);
    }
  };

  const footer = (
    <>
      {view.canCancel ? (
        <Button
          variant="secondary"
          disabled={pending}
          onPress={() => void press({ answer: 'cancel' })}
          testID="rps-pay-cancel"
        >
          {copy.cancelDate}
        </Button>
      ) : null}
      {view.stage === 'choosing' ? (
        <Button
          disabled={pending}
          onPress={() => void press({ answer: 'split', loserPct })}
          testID="rps-split-propose"
        >
          {pending ? copy.sending : copy.choosing.propose}
        </Button>
      ) : (
        <>
          <Button
            variant="secondary"
            disabled={pending}
            onPress={() => void press({ answer: 'no' })}
            testID="rps-pay-no"
          >
            {copy.no}
          </Button>
          <Button
            disabled={pending}
            onPress={() => void press({ answer: 'yes' })}
            testID="rps-pay-yes"
          >
            {pending ? copy.sending : words.yes}
          </Button>
        </>
      )}
    </>
  );

  return (
    <View>
      <Button variant="secondary" onPress={() => setOpen(true)} testID="rps-payment-reopen">
        {copy.reopen}
      </Button>
      <Sheet
        open={open && !suppressed}
        onClose={() => setOpen(false)}
        title={words.title}
        description={words.body}
        footer={footer}
        testID="rps-payment-sheet"
      >
        <View style={{ gap: theme.space[3] }}>
          {problem === null ? null : (
            <Text
              accessibilityLiveRegion="polite"
              testID="rps-payment-error"
              style={{ ...theme.type.bodySm, color: theme.colors.danger }}
            >
              {problem}
            </Text>
          )}
          {view.stage === 'choosing' ? (
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              {copy.choosing.legend}
            </Text>
          ) : null}
          {view.stage === 'choosing' ? (
            <Radio
              label={copy.choosing.legend}
              value={String(loserPct)}
              onChange={(value) => setPicked({ steps, pct: Number(value) })}
              options={view.splitSteps.map((pct) => ({
                value: String(pct),
                label: fill(copy.choosing.option, { mine: pct, theirs: 100 - pct }),
              }))}
              testID="rps-split-picker"
            />
          ) : null}
        </View>
      </Sheet>
    </View>
  );
}
