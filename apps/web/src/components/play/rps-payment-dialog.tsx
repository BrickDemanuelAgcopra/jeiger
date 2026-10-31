'use client';

/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338): the pop-up that asks who pays
 * after a Rock-Paper-Scissors match.
 *
 * The match is for fun, so its result is a suggestion: nothing is charged until
 * the person asked says Yes. What this shows comes whole from the API's
 * `GET /events/:id/rps/payment` — the page never works out who lost:
 *
 * | stage | kind | who sees it | what it offers |
 * |---|---|---|---|
 * | `asked` | `result` | the loser | Yes, I'll pay · No · Cancel the date |
 * | `choosing` | — | the loser, after a No | a split (100/0 … 50/50) · Cancel the date |
 * | `asked` | `split` | the winner | the loser's split: Yes · No |
 * | `asked` | `fallback` | both, after an outage | an equal split: Yes · No |
 * | `waiting` | — | the other person | a quiet line, not a modal |
 *
 * It is the shared Radix `Dialog`, which brings the focus trap, `aria-modal`,
 * Escape and the entrance animation (`animate-fade-up`, dropped under
 * `prefers-reduced-motion`). Closing it does not answer anything: a button
 * stays on the page to open it again, and an unanswered question expires on
 * its own with no charge.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  RadioGroup,
} from '@jeiger/ui';
import type { RpsPaymentView } from '@jeiger/contracts';

import { answerRpsPayment } from '@/actions/rps-payment.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { glassPanel } from '@/components/events/panels';

export interface RpsPaymentDialogProps {
  readonly view: RpsPaymentView;
  readonly csrf: string;
  /** Minted with the page; each answer adds its own suffix in the action. */
  readonly idempotencyKey: string;
  /** The page to land back on: the event page or the play page. */
  readonly returnTo: string;
}

export function RpsPaymentDialog({
  view,
  csrf,
  idempotencyKey,
  returnTo,
}: RpsPaymentDialogProps): React.JSX.Element | null {
  const t = useTranslations('play.payment');
  const descriptionId = useId();
  const [open, setOpen] = useState(true);
  const [result, formAction, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    answerRpsPayment,
    undefined,
  );

  if (view.stage === 'none') return null;
  if (view.stage === 'waiting') {
    return (
      <output
        className={glassPanel({ className: 'type-body-sm text-foreground-muted' })}
        data-testid="rps-payment-waiting"
      >
        {t('waiting')}
      </output>
    );
  }

  const loserPct = view.loserPct ?? 100;
  const copy =
    view.stage === 'choosing'
      ? { title: t('choosing.title'), body: t('choosing.body') }
      : view.kind === 'split'
        ? {
            title: t('split.title'),
            body: t('split.body', { theirs: loserPct, mine: 100 - loserPct }),
          }
        : view.kind === 'fallback'
          ? { title: t('fallback.title'), body: t('fallback.body') }
          : { title: t('result.title'), body: t('result.body') };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        className="self-start"
        onClick={() => setOpen(true)}
        data-testid="rps-payment-reopen"
      >
        {t('reopen')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={descriptionId} data-testid="rps-payment-dialog">
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription id={descriptionId}>{copy.body}</DialogDescription>
          </DialogHeader>

          <FormError result={result} />

          <form action={formAction} className="flex flex-col gap-4">
            <CsrfField token={csrf} />
            <input type="hidden" name="eventId" value={view.eventId} />
            <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
            <input type="hidden" name="returnTo" value={returnTo} />

            {view.stage === 'choosing' ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-2 text-sm font-medium">{t('choosing.legend')}</legend>
                <RadioGroup
                  name="loserPct"
                  required
                  defaultValue={String(view.splitSteps[0] ?? 100)}
                  options={view.splitSteps.map((pct) => ({
                    value: String(pct),
                    label: t('choosing.option', { mine: pct, theirs: 100 - pct }),
                  }))}
                  data-testid="rps-split-picker"
                />
              </fieldset>
            ) : null}

            <DialogFooter className="flex-wrap">
              {view.canCancel ? (
                <Button
                  type="submit"
                  name="answer"
                  value="cancel"
                  variant="secondary"
                  formNoValidate
                  disabled={pending}
                  data-testid="rps-pay-cancel"
                >
                  {t('cancelDate')}
                </Button>
              ) : null}
              {view.stage === 'choosing' ? (
                <Button
                  type="submit"
                  name="answer"
                  value="split"
                  disabled={pending}
                  data-testid="rps-split-propose"
                >
                  {pending ? t('sending') : t('choosing.propose')}
                </Button>
              ) : (
                <>
                  <Button
                    type="submit"
                    name="answer"
                    value="no"
                    variant="secondary"
                    disabled={pending}
                    data-testid="rps-pay-no"
                  >
                    {t('no')}
                  </Button>
                  <Button
                    type="submit"
                    name="answer"
                    value="yes"
                    disabled={pending}
                    data-testid="rps-pay-yes"
                  >
                    {pending ? t('sending') : view.kind === 'result' ? t('result.yes') : t('yes')}
                  </Button>
                </>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
