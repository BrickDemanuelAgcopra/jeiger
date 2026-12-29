'use client';

/**
 * A campaign's decisions (`ADS-1`; P95 · TASK-095).
 *
 * One `<form>` per decision, each with its own note (P82b's rule: a reason
 * typed for a rejection must never travel with an approval), drawn from
 * `adminCampaignDecisions` for the status the page read. Each dispatches from
 * `onSubmit` so a refusal — a missing note — keeps what was typed (P88e).
 */

import { useActionState, useTransition } from 'react';
import { AD_REVIEW_REASONS, type AdCampaignStatus } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { decideCampaignAction, setCampaignQualityAction } from '@/actions/ad-campaigns.actions';
import { FormMessage } from '@/components/form-message';
import { AD_DECISION_LABELS, AD_REVIEW_REASON_LABELS, type AdDecision } from '@/lib/ad-consoles';

function fieldError(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === path)?.message;
}

const NOTE_HINT: Readonly<Record<AdDecision, string>> = {
  approve: 'Optional. Shown to the advertiser.',
  reject: 'Required. Shown to the advertiser; a promotion is refunded.',
  suspend: 'Required. Why it stops serving.',
  reinstate: 'Required. Why it may serve again.',
  cancel: 'Required. It never serves again; what it spent is still invoiced.',
};

export function CampaignDecisionForm({
  csrfField,
  campaignId,
  from,
  decision,
}: {
  readonly csrfField: React.ReactNode;
  readonly campaignId: string;
  readonly from: AdCampaignStatus;
  readonly decision: AdDecision;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(decideCampaignAction, IDLE);
  const [, startTransition] = useTransition();

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
      className="flex flex-wrap items-end gap-2"
    >
      {csrfField}
      <input type="hidden" name="campaignId" value={campaignId} />
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="decision" value={decision} />
      {decision === 'reject' ? (
        <Select
          name="reason"
          label="Rule"
          defaultValue="other"
          options={AD_REVIEW_REASONS.map((value) => ({
            value,
            label: AD_REVIEW_REASON_LABELS[value],
          }))}
        />
      ) : null}
      <Input
        id={`note-${decision}`}
        name="note"
        label={`Note (${AD_DECISION_LABELS[decision].toLowerCase()})`}
        maxLength={500}
        hint={NOTE_HINT[decision]}
        error={fieldError(state, 'note')}
        containerClassName="min-w-72"
      />
      <Button
        type="submit"
        size="sm"
        loading={pending}
        variant={
          decision === 'reject' || decision === 'suspend' || decision === 'cancel'
            ? 'danger'
            : 'primary'
        }
      >
        {AD_DECISION_LABELS[decision]}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

export function CampaignQualityForm({
  csrfField,
  campaignId,
  quality,
}: {
  readonly csrfField: React.ReactNode;
  readonly campaignId: string;
  readonly quality: number;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(setCampaignQualityAction, IDLE);
  const [, startTransition] = useTransition();

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
      className="flex flex-wrap items-end gap-2"
    >
      {csrfField}
      <input type="hidden" name="campaignId" value={campaignId} />
      <Input
        id="campaign-quality"
        name="quality"
        label="Quality"
        type="number"
        step={0.001}
        min={0.001}
        max={1}
        defaultValue={String(quality)}
        hint="0.001–1. The auction ranks by eCPM × quality × relevance."
        error={fieldError(state, 'quality')}
      />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Save quality
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
