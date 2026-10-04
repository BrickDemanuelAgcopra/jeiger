'use client';

/**
 * One person Bee proposed (TASK-105c · `DATE-7`; ADR-161 §3).
 *
 * The card is the other person's public card (Discover's way of drawing
 * somebody by id), why Bee chose them — the model's one sentence, or "your
 * answers are alike" when Bee ranked by answers — and what this person can do
 * now (`beeProposalStepOf`): accept or decline while it is open and unanswered,
 * otherwise a sentence. The other person's answer is never shown; only a match
 * says both said yes.
 *
 * The outcome goes to the section's provider (`useDatingOutcome`), because the
 * answer re-renders the page and this card's buttons with it.
 */

import { useActionState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { BeeProposal, BeeRespondResult } from '@jeiger/contracts';

import { respondToBee } from '@/actions/dating.actions';
import type { ActionResult } from '@/actions/action-result';
import { useDatingOutcome } from '@/components/dating/dating-outcome';
import { CsrfField } from '@/components/forms/form-parts';
import { beeProposalStepOf } from '@/lib/bee-view';

type Outcome = ActionResult<BeeRespondResult> | undefined;

export function BeeProposalActions({
  proposal,
  name,
  csrf,
}: {
  readonly proposal: BeeProposal;
  readonly name: string;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('dating.bee.proposals');
  const publish = useDatingOutcome();
  const step = beeProposalStepOf(proposal);

  const [, respond, responding] = useActionState(async (_previous: Outcome, form: FormData) => {
    const result = await respondToBee(undefined, form);
    if (!result.ok) {
      publish({ kind: 'error', message: result.message });
    } else if (result.data.matched) {
      publish({ kind: 'match', name });
    } else {
      publish({
        kind: form.get('response') === 'decline' ? 'beeDeclined' : 'beeAccepted',
        name,
      });
    }
    return result;
  }, undefined);

  if (step === 'answer') {
    return (
      <div className="flex flex-col gap-2">
        <p className="type-caption text-foreground-muted">
          {t('answerBy', { at: new Date(proposal.expiresAt) })}
        </p>
        <div className="flex flex-wrap gap-2">
          {(['decline', 'accept'] as const).map((response) => (
            <form key={response} action={respond}>
              <CsrfField token={csrf} />
              <input type="hidden" name="proposalId" value={proposal.id} />
              <input type="hidden" name="response" value={response} />
              <Button
                type="submit"
                variant={response === 'accept' ? 'uv' : 'secondary'}
                disabled={responding}
              >
                {t(response, { name })}
              </Button>
            </form>
          ))}
        </div>
      </div>
    );
  }

  return (
    <p className="type-body-sm" data-testid="bee-proposal-step" data-step={step}>
      {step === 'matched' ? (
        <>
          {t('matched', { name })}{' '}
          <Link href="/dating/matches" className="underline underline-offset-2">
            {t('toMatches')}
          </Link>
        </>
      ) : step === 'waiting' ? (
        t('waiting', { name })
      ) : (
        t(step)
      )}
    </p>
  );
}
