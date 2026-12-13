'use client';

/**
 * The status and featured controls (`BIZ-3`, `masonry.featured.buy`).
 *
 * ## The featured control is the one entitlement prompt in this app
 *
 * `PUT /products/:id/featured` carries `@Requires('masonry.featured.buy')`,
 * which is a **limit**-kind key: a plan buys N placements at once. `<Gate>`
 * resolves it through the same `can()` SDK the server uses, and renders one of
 * three things — the button, an upgrade prompt, or nothing — from
 * `gateOutcome`. Nothing here names a plan, which is the rule CLAUDE.md states.
 *
 * **Un-featuring is never gated.** `DELETE /featured` carries no `@Requires()`
 * at the API, deliberately: a business whose plan lapsed must still be able to
 * take its own product out of the paid pool, and a gate there would trap them
 * in a placement they can no longer pay for. So the "stop featuring" button is
 * outside the gate.
 *
 * ## The status the screen shows is the one the API settled on
 *
 * Publishing under `product.review_required` lands at `pending`, not `active`.
 * The action returns whatever came back and this renders that, so a business
 * whose product went to a queue is told rather than left looking at a button
 * that appears not to have worked.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { PERMIT_REQUIRED } from '@jeiger/contracts';
import { Badge, Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setProductFeaturedAction, setProductStatusAction } from '@/actions/product.actions';
import { FormMessage } from '@/components/form-message';
import { Gate } from '@/components/can/gate';
import type { ProductView } from '@/lib/server/products';

export function ProductStatusControls({
  businessId,
  product,
  csrfField,
}: {
  readonly businessId: string;
  readonly product: ProductView;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('products');
  const [state, action, pending] = useActionState<
    ActionResult<{ status: string }> | undefined,
    FormData
  >(setProductStatusAction, IDLE);

  const status = state?.ok === true ? state.data.status : product.status;
  const next = status === 'active' ? 'draft' : 'active';

  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="productId" value={product.id} />
      <input type="hidden" name="status" value={next} />

      <Badge size="sm">{t(`statuses.${status}`)}</Badge>
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        {next === 'active' ? t('publish') : t('unpublish')}
      </Button>
      {state?.ok === false && state.code === PERMIT_REQUIRED ? (
        // TASK-295: the API's sentence names the kinds; this points at where to file them.
        <p role="alert" className="text-sm text-danger" data-testid="publish-permit-required">
          {state.message}{' '}
          <a className="text-link underline underline-offset-2" href="#permits">
            {t('permitRequiredLink')}
          </a>
        </p>
      ) : (
        <FormMessage state={state} />
      )}
    </form>
  );
}

export function ProductFeatureControl({
  businessId,
  product,
  csrfField,
  upgradeHref,
}: {
  readonly businessId: string;
  readonly product: ProductView;
  readonly csrfField: React.ReactNode;
  readonly upgradeHref: string;
}): React.JSX.Element {
  const t = useTranslations('products');
  const [state, action, pending] = useActionState<
    ActionResult<{ featured: boolean }> | undefined,
    FormData
  >(setProductFeaturedAction, IDLE);

  const featured = state?.ok === true ? state.data.featured : product.featured;

  // Releasing a placement is ungated — see the header.
  if (featured) {
    return (
      <form action={action} className="flex items-center gap-3">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="productId" value={product.id} />
        <input type="hidden" name="featured" value="false" />
        <Badge size="sm" tone="ember">
          {t('featured')}
        </Badge>
        <Button type="submit" size="sm" variant="ghost" loading={pending}>
          {t('unfeature')}
        </Button>
        <FormMessage state={state} />
      </form>
    );
  }

  return (
    <Gate
      feature="masonry.featured.buy"
      upgrade={
        <p className="text-sm text-foreground-muted">
          {t('featureUpgrade')}{' '}
          <a className="text-link underline underline-offset-2" href={upgradeHref}>
            {t('featureUpgradeCta')}
          </a>
        </p>
      }
    >
      <form action={action} className="flex items-center gap-3">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="productId" value={product.id} />
        <input type="hidden" name="featured" value="true" />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={pending}
          /*
           * `products_featured_check` refuses the pair in the database and the
           * service refuses it above that, so a disabled button here is the
           * third line rather than the only one — but it is the one that
           * explains itself before a click.
           */
          disabled={product.status !== 'active'}
        >
          {t('feature')}
        </Button>
        <FormMessage state={state} />
      </form>
    </Gate>
  );
}
