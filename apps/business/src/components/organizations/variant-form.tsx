'use client';

/**
 * Draft a creative variant for a campaign, or change one (P101l · `ADS-3`
 * over P101g): standard, **co-branded** (names a partner listing by its
 * address — the partner's own marketing member then approves before review)
 * or **dynamic** (a template naming `{{location.name}}` or `{{location.city}}`,
 * filled for each covered location; the previews are on the variant's page).
 * Parsed with `AdCreativeVariantWriteSchema` in the action; a refusal keeps
 * every box (P100k).
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import {
  AD_CREATIVE_BODY_MAX,
  AD_CREATIVE_HEADLINE_MAX,
  AD_CREATIVE_VARIANT_KINDS,
  AD_CTA_KEYS,
  AD_DYNAMIC_CREATIVE_TOKENS,
  type AdCreativeVariant,
  type AdCreativeVariantKind,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveVariantAction } from '@/actions/organization-ads.actions';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import { VARIANT_FIELDS as F } from '@/lib/organization-creatives';

export function VariantForm({
  organizationId,
  campaignId,
  variant,
  csrfField,
}: {
  readonly organizationId: string;
  readonly campaignId: string;
  readonly variant?: AdCreativeVariant;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.ads.creatives');
  const tAds = useTranslations('ads');
  const ids = useId();
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    saveVariantAction,
    IDLE,
  );
  const [kind, setKind] = useState<AdCreativeVariantKind>(variant?.kind ?? 'standard');
  const errorAt = (control: string): string | undefined => {
    if (state?.ok !== false) return undefined;
    const found = state.fieldErrors.find(
      (error) =>
        error.path === control || (control === F.partner && error.path === 'partnerBusinessId'),
    );
    if (found === undefined) return undefined;
    return t.has(`problems.${found.message}`) ? t(`problems.${found.message}`) : found.message;
  };

  return (
    <form
      onSubmit={submitWithoutReset(action)}
      className="flex flex-col gap-4"
      aria-label={variant === undefined ? t('newLabel') : t('editLabel')}
      data-testid="variant-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="campaignId" value={campaignId} />
      {variant === undefined ? null : <input type="hidden" name={F.variantId} value={variant.id} />}
      {variant?.partner === null || variant?.partner === undefined ? null : (
        <input type="hidden" name={F.currentPartner} value={variant.partner.businessId} />
      )}

      <fieldset className="flex flex-col gap-1 text-sm">
        <legend className="mb-1 font-medium">{t('kind')}</legend>
        {AD_CREATIVE_VARIANT_KINDS.map((choice) => (
          <label key={choice} className="flex items-center gap-2">
            <input
              type="radio"
              name={F.kind}
              value={choice}
              checked={kind === choice}
              onChange={() => setKind(choice)}
              data-testid={`variant-kind-${choice}`}
            />
            <span>{t(`kinds.${choice}`)}</span>
          </label>
        ))}
      </fieldset>

      {kind === 'co_branded' ? (
        <Input
          name={F.partner}
          label={t('partner')}
          hint={t('partnerHint')}
          defaultValue=""
          error={errorAt(F.partner)}
          data-testid="variant-partner"
        />
      ) : null}
      {kind === 'dynamic' ? (
        <p className="text-xs text-foreground-muted" data-testid="variant-tokens">
          {t('tokensHint', {
            tokens: AD_DYNAMIC_CREATIVE_TOKENS.map((token) => `{{${token}}}`).join(', '),
          })}
        </p>
      ) : null}

      <Input
        name={F.headline}
        label={t('headline')}
        maxLength={AD_CREATIVE_HEADLINE_MAX}
        defaultValue={variant?.headline ?? ''}
        error={errorAt(F.headline)}
        required
        data-testid="variant-headline"
      />
      <Input
        name={F.body}
        label={t('body')}
        maxLength={AD_CREATIVE_BODY_MAX}
        defaultValue={variant?.body ?? ''}
        error={errorAt(F.body)}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-cta`} className="text-sm">
          {t('cta')}
        </label>
        <select
          id={`${ids}-cta`}
          name={F.cta}
          defaultValue={variant?.cta ?? 'learn_more'}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        >
          {AD_CTA_KEYS.map((cta) => (
            <option key={cta} value={cta}>
              {tAds(`ctas.${cta}`)}
            </option>
          ))}
        </select>
      </div>

      {state?.ok === false ? (
        <p
          role="alert"
          className="text-sm text-danger"
          data-testid="variant-refusal"
          data-code={state.code}
        >
          {state.message}
        </p>
      ) : null}
      <div>
        <Button type="submit" loading={pending} data-testid="variant-save">
          {variant === undefined ? t('create') : t('save')}
        </Button>
      </div>
    </form>
  );
}
