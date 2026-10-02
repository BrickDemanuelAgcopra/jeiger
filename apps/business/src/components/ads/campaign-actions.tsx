'use client';

/**
 * Submit, pause, resume, cancel — drawn from `campaignActionsFor`, which reads
 * the transition table `CampaignService` asks under its lock (P93a). A
 * campaign with nothing left to do says so rather than drawing nothing.
 *
 * One `useActionState` for the row, shared by its small forms (a `'use
 * client'` file cannot declare a Server Action inline, P81b). Success
 * redirects, so the only answer this component ever renders is a refusal.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { AdCampaign } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { moveCampaign } from '@/actions/ads.actions';
import { AdsRefusal } from '@/components/ads/ads-parts';
import { ADS_OWNER_FIELD, type AdsOwner } from '@/lib/ads-owner';
import { campaignActionsFor } from '@/lib/ads-view';

export function CampaignActions({
  owner,
  campaign,
  csrfField,
  from,
  canStart,
}: {
  /** Whose campaign or invoice: a listing's or an organization's (P101i). */
  readonly owner: AdsOwner;
  readonly campaign: Pick<AdCampaign, 'id' | 'kind' | 'status'>;
  readonly csrfField: React.ReactNode;
  /** The page the buttons are on, so the redirect lands back there. */
  readonly from: 'list' | 'promotions' | 'campaign';
  /**
   * Whether `can('ads.campaigns')` allows. Submitting and resuming carry
   * `@Requires('ads.campaigns')`; pausing and cancelling never do, because a
   * lapsed plan must still be able to stop spending.
   */
  readonly canStart: boolean;
}): React.JSX.Element {
  const t = useTranslations('ads');
  const [state, action, pending] = useActionState<ActionResult<AdCampaign> | undefined, FormData>(
    moveCampaign,
    IDLE,
  );

  const offered = campaignActionsFor(campaign).filter(
    (move) => canStart || move === 'pause' || move === 'cancel',
  );

  if (offered.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid={`campaign-settled-${campaign.id}`}>
        {t('campaign.nothing')}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {offered.map((move) => (
          <form key={move} action={action}>
            {csrfField}
            <input type="hidden" name={ADS_OWNER_FIELD[owner.type]} value={owner.id} />
            <input type="hidden" name="campaignId" value={campaign.id} />
            <input type="hidden" name="action" value={move} />
            <input type="hidden" name="from" value={from} />
            <Button
              type="submit"
              size="sm"
              variant={move === 'submit' || move === 'resume' ? 'primary' : 'secondary'}
              loading={pending}
              data-testid={`campaign-${move}-${campaign.id}`}
            >
              {t(`actions.${move}`)}
            </Button>
          </form>
        ))}
      </div>
      <AdsRefusal state={state} testId={`campaign-refusal-${campaign.id}`} />
    </div>
  );
}
