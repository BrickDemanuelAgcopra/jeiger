'use server';

/**
 * Money ▸ Cost-Share Settlements' four decisions (P77 · TASK-077b · `CS-8`,
 * `PAY-3`; ADR-085 §4–§6).
 *
 * - **Release hold** — `permission.finance.manage`: a settlement held because
 *   its venue could not be paid, or a hold nobody else will lift. The API
 *   refuses while a card dispute is open (ADR-009 q2).
 * - **Retry payout** — `permission.finance.manage`: a payout Stripe refused, or
 *   a venue whose booking was never accepted, paid on finance's word.
 * - **Refund** — `permission.refund.issue`: every paid share back in full.
 * - **Cancel** — `permission.refund.issue`: a settlement nobody paid into.
 *
 * Each checks its permission here as well as at the API (the gifts rule), and
 * each is audited by the API in its own transaction. Success redirects to the
 * settlement with `?done=<decision>`: every decision changes which controls the
 * page offers, so a message kept in the form would unmount with it (P52).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { IdSchema } from '@jeiger/contracts';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import type { SettlementDecision } from '@/lib/settlement-decisions';

const SETTLEMENTS_PATH = '/money/cost-share-settlements';

type Decision = SettlementDecision;

const PERMISSION: Readonly<
  Record<Decision, 'permission.finance.manage' | 'permission.refund.issue'>
> = {
  release: 'permission.finance.manage',
  payout: 'permission.finance.manage',
  refund: 'permission.refund.issue',
  cancel: 'permission.refund.issue',
};

const FALLBACK: Readonly<Record<Decision, string>> = {
  release: 'The hold could not be released.',
  payout: 'The payout could not be retried.',
  refund: 'The settlement could not be refunded.',
  cancel: 'The settlement could not be cancelled.',
};

async function decide(form: FormData, decision: Decision): Promise<ActionResult<{ id: string }>> {
  const guard = await authorise(form, PERMISSION[decision]);
  if (!guard.ok) return guard;

  const settlementId = IdSchema.safeParse(form.get('settlementId'));
  if (!settlementId.success) return failure('That settlement could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/settlements/${encodeURIComponent(settlementId.data)}/${decision}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) return failure(error.envelope.message, { code: error.code });
    return failure(FALLBACK[decision]);
  }
  revalidatePath(SETTLEMENTS_PATH);
  revalidatePath(`${SETTLEMENTS_PATH}/${settlementId.data}`);
  redirect(`${SETTLEMENTS_PATH}/${settlementId.data}?done=${decision}`);
}

type Result = ActionResult<{ id: string }> | undefined;

export async function releaseSettlementAction(_previous: Result, form: FormData) {
  return decide(form, 'release');
}

export async function retrySettlementPayoutAction(_previous: Result, form: FormData) {
  return decide(form, 'payout');
}

export async function refundSettlementAction(_previous: Result, form: FormData) {
  return decide(form, 'refund');
}

export async function cancelSettlementAction(_previous: Result, form: FormData) {
  return decide(form, 'cancel');
}
