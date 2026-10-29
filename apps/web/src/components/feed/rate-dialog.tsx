'use client';

/**
 * `HOME-3`'s **Rate** (feature map §6: "Rate/review product (1–5 + text +
 * media)").
 *
 * ## The viewer's one rating, set rather than posted
 *
 * `PUT /products/:id/rating { rating }` (TASK-182, PRD §12 q1292) is the whole
 * of it. `apps/api` upserts the caller's `REV-1` review through
 * `modules/content` — the effect belongs to the module that owns the table — so
 * this dialog does **not** also call the review endpoint. The dialog opens on
 * the stars the viewer already gave (`initialRating`), and draws as many stars
 * as `review.rating_scale_max` says (`scaleMax`), not a fixed five.
 *
 * The prose-and-photos composer is a different surface with a different shape,
 * and it lives where the reviews are: `components/reviews/review-composer.tsx`
 * on the business page. This is the one-tap version `HOME-3` asks for, and it
 * links to the other.
 *
 * ## The stars are radio buttons, not a row of clickable icons
 *
 * A rating is a single choice from five, which is what a radio group *is*.
 * Arrow keys move between them, the group has one tab stop, the current value
 * is announced, and it submits without script. A row of `<button>`s would be
 * five tab stops announcing "star, star, star, star, star".
 */

import { Fragment, useActionState, useId } from 'react';
import { useTranslations } from 'next-intl';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Icon,
  cn,
} from '@jeiger/ui';
import { RATING_FLOOR, type ProductRatingResult } from '@jeiger/contracts';

import { rateProduct } from '@/actions/product.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface RateDialogProps {
  readonly csrf: string;
  /** The product being rated, or `null` when the dialog is closed. */
  readonly product: { readonly id: string; readonly name: string } | null;
  /** `review.rating_scale_max`, as the API serves it. */
  readonly scaleMax: number;
  /** The stars this viewer already gave, or `null` until they rate it. */
  readonly initialRating?: number | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRated?: (productId: string, rating: number) => void;
}

export function RateDialog({
  csrf,
  product,
  scaleMax,
  initialRating = null,
  onOpenChange,
  onRated,
}: RateDialogProps): React.JSX.Element {
  const t = useTranslations('feed.rate');
  const groupId = useId();

  const [result, formAction, pending] = useActionState<
    ActionResult<ProductRatingResult> | undefined,
    FormData
  >(async (previous, form) => {
    const outcome = await rateProduct(previous, form);
    if (outcome.ok) {
      onRated?.(product?.id ?? '', outcome.data.myRating);
      onOpenChange(false);
    }
    return outcome;
  }, undefined);

  return (
    <Dialog open={product !== null} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={`${groupId}-description`}>
        <DialogHeader>
          <DialogTitle>{t('title', { name: product?.name ?? '' })}</DialogTitle>
          <DialogDescription id={`${groupId}-description`}>
            {t('description', { max: scaleMax })}
          </DialogDescription>
        </DialogHeader>

        <FormError result={result} />

        {/* Keyed by product, so each opening starts from that product's own rating. */}
        <form key={product?.id ?? 'none'} action={formAction} className="flex flex-col gap-4">
          <CsrfField token={csrf} />
          <input type="hidden" name="productId" value={product?.id ?? ''} />

          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{t('legend')}</legend>

            {/*
              Rendered **highest first** in a `flex-row-reverse` row, so the
              stars read 1→5 on screen while 5→1 in the DOM.

              That inversion is the whole trick: CSS can only reach *subsequent*
              siblings, and in this order "the checked input and everything after
              it" is exactly "this star and every lower one". So `peer-checked`
              fills the rating and `label:hover ~ label` previews it, with no
              JavaScript at all — the dialog is correct before hydration and with
              scripting off.

              A flat sibling list, not one wrapper per star: a wrapper would put
              the labels in different subtrees and `~` would stop reaching them.

              Each star is an outline with a filled copy over it (`.jg-star-fill`
              in `@jeiger/ui`): the fill fades and scales in — transform and
              opacity only — 30 ms after the star to its left, so a rating
              fills left to right; none of it under Reduce Motion (TASK-182).
              `--jg-star-count` shortens that step on a long scale, so the
              whole fill stays within 300 ms (TASK-183).
            */}
            <div
              className="flex flex-row-reverse justify-end gap-1"
              style={{ '--jg-star-count': scaleMax } as React.CSSProperties}
            >
              {Array.from({ length: scaleMax }, (_, index) => {
                const value = scaleMax - index;
                const id = `${groupId}-${value}`;

                return (
                  <Fragment key={value}>
                    <input
                      type="radio"
                      id={id}
                      name="rating"
                      value={value}
                      required
                      min={RATING_FLOOR}
                      max={scaleMax}
                      defaultChecked={value === initialRating}
                      className="peer sr-only"
                    />
                    <label
                      htmlFor={id}
                      style={{ '--jg-star-index': value - 1 } as React.CSSProperties}
                      className={cn(
                        'jg-star relative cursor-pointer rounded-sm p-1 text-border',
                        // Filled: the checked star and every lower one…
                        'peer-checked:[&_.jg-star-fill]:scale-100 peer-checked:[&_.jg-star-fill]:opacity-100',
                        // …and the hover preview: this star and every lower one.
                        'hover:[&_.jg-star-fill]:scale-100 hover:[&_.jg-star-fill]:opacity-100',
                        '[&:hover~.jg-star_.jg-star-fill]:scale-100 [&:hover~.jg-star_.jg-star-fill]:opacity-100',
                        'peer-focus-visible:ring-2 peer-focus-visible:ring-ring',
                      )}
                    >
                      <span className="relative block size-7">
                        <Icon name="star" className="size-7" />
                        <Icon
                          name="star"
                          className="jg-star-fill size-7 text-brand"
                          fill="currentColor"
                        />
                      </span>
                      {/* The only accessible name this control has. */}
                      <span className="sr-only">{t('star', { value })}</span>
                    </label>
                  </Fragment>
                );
              })}
            </div>
          </fieldset>

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? t('saving') : t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
