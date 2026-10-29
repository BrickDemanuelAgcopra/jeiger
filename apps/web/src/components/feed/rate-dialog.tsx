'use client';

/**
 * `HOME-3`'s **Rate** (feature map §6: "Rate/review product (1–5 + text +
 * media)").
 *
 * ## One star, posted as a card action rather than as a review
 *
 * `POST /products/:id/actions { type: 'rate', rating }` is the whole of it.
 * `apps/api` turns that into a `REV-1` review through `modules/content` — the
 * effect belongs to the module that owns the table — so this dialog does **not**
 * also call the review endpoint. Doing both would be the same write twice, and
 * the second would fail on the API's one-review-per-person rule.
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
import { DEFAULT_RATING_SCALE_MAX, RATING_FLOOR } from '@jeiger/contracts';

import { recordProductAction, type ProductActionOutcome } from '@/actions/product.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface RateDialogProps {
  readonly csrf: string;
  /** The product being rated, or `null` when the dialog is closed. */
  readonly product: { readonly id: string; readonly name: string } | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRated?: (productId: string) => void;
}

export function RateDialog({
  csrf,
  product,
  onOpenChange,
  onRated,
}: RateDialogProps): React.JSX.Element {
  const t = useTranslations('feed.rate');
  const groupId = useId();

  const [result, formAction, pending] = useActionState<
    ActionResult<ProductActionOutcome> | undefined,
    FormData
  >(async (previous, form) => {
    const outcome = await recordProductAction(previous, form);
    if (outcome.ok) {
      onRated?.(product?.id ?? '');
      onOpenChange(false);
    }
    return outcome;
  }, undefined);

  return (
    <Dialog open={product !== null} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={`${groupId}-description`}>
        <DialogHeader>
          <DialogTitle>{t('title', { name: product?.name ?? '' })}</DialogTitle>
          <DialogDescription id={`${groupId}-description`}>{t('description')}</DialogDescription>
        </DialogHeader>

        <FormError result={result} />

        <form action={formAction} className="flex flex-col gap-4">
          <CsrfField token={csrf} />
          <input type="hidden" name="productId" value={product?.id ?? ''} />
          <input type="hidden" name="type" value="rate" />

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
            */}
            <div className="flex flex-row-reverse justify-end gap-1">
              {Array.from({ length: DEFAULT_RATING_SCALE_MAX }, (_, index) => {
                const value = DEFAULT_RATING_SCALE_MAX - index;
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
                      max={DEFAULT_RATING_SCALE_MAX}
                      className="peer sr-only"
                    />
                    <label
                      htmlFor={id}
                      className={cn(
                        'jg-star cursor-pointer rounded-sm p-1 text-border transition-colors',
                        'peer-checked:text-brand',
                        // The hover preview: this star and every lower one.
                        'hover:text-brand [&:hover~.jg-star]:text-brand',
                        'peer-focus-visible:ring-2 peer-focus-visible:ring-ring',
                        'motion-reduce:transition-none',
                      )}
                    >
                      <Icon name="star" className="size-7" fill="currentColor" />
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
