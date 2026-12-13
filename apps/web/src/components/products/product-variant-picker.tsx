/**
 * The product page's variant pickers (TASK-294 · `BIZ-12` C): one group per
 * axis ("Color Family", "Size"), each option a link to the combination it
 * leads to (`?variant=`), the chosen one marked `aria-current`, an option
 * whose combinations cannot be bought drawn disabled and said so. An option
 * with a photo shows it as a swatch, as Lazada's and Shopee's pickers do.
 *
 * A Server Component: the choice is the address, so it works with no script.
 */

import type { Route } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { chipVariants } from '@jeiger/ui';

import type { ProductVariantView } from '@/lib/product-variant-view';

export async function ProductVariantPicker({
  view,
  hrefOf,
  swatches,
}: {
  readonly view: ProductVariantView;
  /** The page's address with `?variant=` set to this id. */
  readonly hrefOf: (variantId: string) => string;
  /** Option photos by media id (thumbnail URLs). */
  readonly swatches: ReadonlyMap<string, string>;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('products.variants');
  return (
    <div className="flex flex-col gap-3" data-testid="product-variants">
      {view.pickers.map((picker) => (
        <fieldset key={picker.axis} className="flex flex-col gap-1.5">
          <legend className="type-label">
            {(() => {
              const chosen = picker.options.find((option) => option.selected);
              return chosen === undefined
                ? picker.axis
                : t('chosen', { axis: picker.axis, option: chosen.value });
            })()}
          </legend>
          <ul className="flex flex-wrap gap-2">
            {picker.options.map((option) => {
              const swatch = option.imageId === null ? undefined : swatches.get(option.imageId);
              const body = (
                <>
                  {swatch === undefined ? null : (
                    <img
                      src={swatch}
                      alt=""
                      width={24}
                      height={24}
                      className="size-6 rounded-sm object-cover"
                    />
                  )}
                  <span>{option.value}</span>
                </>
              );
              return (
                <li key={option.value}>
                  {option.variantId === null ? (
                    <span
                      aria-disabled="true"
                      title={t('unavailable', { option: option.value })}
                      className={`${chipVariants({ size: 'sm', selected: false })} cursor-not-allowed line-through opacity-50`}
                    >
                      {body}
                      <span className="sr-only">{t('unavailable', { option: option.value })}</span>
                    </span>
                  ) : (
                    <Link
                      href={hrefOf(option.variantId) as Route}
                      scroll={false}
                      aria-current={option.selected ? 'true' : undefined}
                      className={`${chipVariants({ size: 'sm', selected: option.selected })} inline-flex items-center gap-1.5`}
                    >
                      {body}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </fieldset>
      ))}
      {view.selected === undefined ? (
        <p className="text-sm text-foreground-muted">{t('noneAvailable')}</p>
      ) : null}
    </div>
  );
}
