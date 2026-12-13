/**
 * `/gifts/new?productId=…[&collectionId=…&itemId=…]` — the "Gift this"
 * checkout (P76 · TASK-076b · `HOME-5`, `COL-2`).
 *
 * Reached from a masonry card's menu, from a shared Wishlist's "Gift this",
 * and from the phone, which opens this page rather than carrying a card form
 * of its own (ADR-084; PRD §12 q474). The quote is the API's — price, gift fee
 * for the viewer's region, total, expiry — and a refusal is worded, never an
 * empty form: `can()`'s step for `gift.send`, or the gift module's reason.
 *
 * The query is validated against closed shapes before anything is read: an id
 * that is not a uuid is a missing product, not a request.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { giftCheckoutPath, IdSchema, variantLabelOf, variantSelectable } from '@jeiger/contracts';
import { chipVariants, formatMoney } from '@jeiger/ui';

import { GiftCheckout } from '@/components/gifts/gift-checkout';
import { can } from '@/lib/server/can';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { giftQuote, isGiftRefused } from '@/lib/server/gifts';
import { productById } from '@/lib/server/product-page';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('gifts.checkout');
  return { title: t('title'), robots: { index: false, follow: false } };
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function NewGiftPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, signedIn, locale] = await Promise.all([
    searchParams,
    getTranslations('gifts.checkout'),
    hasSessionCookie(),
    getLocale(),
  ]);

  const productId = IdSchema.safeParse(first(query['productId']));
  // TASK-294: the combination chosen on the product page; its price is the API's.
  const variantId = IdSchema.safeParse(first(query['variantId']));
  const collectionId = IdSchema.safeParse(first(query['collectionId']));
  const itemId = IdSchema.safeParse(first(query['itemId']));
  const wishlist =
    collectionId.success && itemId.success
      ? { collectionId: collectionId.data, itemId: itemId.data }
      : null;

  if (!signedIn) {
    const back = new URLSearchParams();
    if (productId.success) back.set('productId', productId.data);
    if (variantId.success) back.set('variantId', variantId.data);
    if (wishlist !== null) {
      back.set('collectionId', wishlist.collectionId);
      back.set('itemId', wishlist.itemId);
    }
    redirect(`/login?next=${encodeURIComponent(`/gifts/new?${back.toString()}`)}`);
  }

  // The quote is a read and is not gated; the capability is asked first so a
  // person whose `gift.send` is off is told why rather than shown a card form
  // the API would refuse (`can()`'s step, the same answer `POST /gifts` gives).
  const [decision, quote, csrf] = await Promise.all([
    can('gift.send'),
    productId.success
      ? giftQuote(productId.data, variantId.success ? variantId.data : undefined)
      : Promise.resolve(null),
    csrfToken(),
  ]);

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="type-h1">{t('title')}</h1>
      {!decision.allowed ? (
        <output className="block type-body-sm text-foreground-muted" data-testid="gift-refused">
          {refusedCopy(t, decision.reason, t('refused.other'))}
        </output>
      ) : quote === null ? (
        <output className="block type-body-sm text-foreground-muted">{t('notFound')}</output>
      ) : isGiftRefused(quote) ? (
        <>
          <output className="block type-body-sm text-foreground-muted" data-testid="gift-refused">
            {refusedCopy(t, quote.reason, quote.message)}
          </output>
          {/* TASK-294: a product sold in variants is gifted as one — choose it here,
              including for a Wishlist entry wished before variants existed. */}
          {productId.success &&
          (quote.reason === 'variant_required' || quote.reason === 'variant_unavailable') ? (
            <VariantChoice
              productId={productId.data}
              wishlist={wishlist}
              label={t('chooseVariant')}
            />
          ) : null}
        </>
      ) : (
        <GiftCheckout
          csrf={csrf}
          quote={quote}
          locale={locale}
          publishableKey={stripePublishableKey()}
          wishlist={wishlist}
        />
      )}
      <Link
        href="/gifts/sent"
        className="type-body-sm text-link underline-offset-2 hover:underline"
      >
        {t('yourGifts')}
      </Link>
    </div>
  );
}

/**
 * TASK-294 · the combinations that can be bought, each a link back to this
 * checkout naming it; the quote then prices it on the server.
 */
async function VariantChoice({
  productId,
  wishlist,
  label,
}: {
  readonly productId: string;
  readonly wishlist: { readonly collectionId: string; readonly itemId: string } | null;
  readonly label: string;
}): Promise<React.JSX.Element | null> {
  const product = await productById(productId);
  const choices = (product?.variants ?? []).filter(variantSelectable);
  if (product === null || choices.length === 0) return null;
  return (
    <nav aria-label={label} className="flex flex-col gap-2" data-testid="gift-variant-choice">
      <p className="type-label">{label}</p>
      <ul className="flex flex-wrap gap-2">
        {choices.map((variant) => (
          <li key={variant.id}>
            <Link
              href={giftCheckoutPath(productId, wishlist, variant.id) as Route}
              className={chipVariants({ size: 'md', selected: false })}
            >
              {variant.priceMinor === null
                ? variantLabelOf(variant.options)
                : `${variantLabelOf(variant.options)} · ${formatMoney(variant.priceMinor, product.currency)}`}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function refusedCopy(
  t: Awaited<ReturnType<typeof getTranslations>>,
  reason: string | undefined,
  fallback: string,
): string {
  const known = [
    'not_priced',
    'out_of_stock',
    'fee_currency_mismatch',
    'variant_required',
    'variant_unavailable',
    'plan',
    'flag',
    'geo',
  ];
  return reason !== undefined && known.includes(reason) ? t(`refused.${reason}`) : fallback;
}
