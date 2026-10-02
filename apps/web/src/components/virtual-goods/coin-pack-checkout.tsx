'use client';

/**
 * A coin pack bought with money (P102c · TASK-102c · `RPS-8`, `PAY-2`; P102b's
 * `POST /me/coins/purchases`).
 *
 * Its own module because `@stripe/stripe-js` injects Stripe's script when it is
 * imported: kept beside the shop's forms, every view of the shop and the
 * inventory would load a third party's script and frame for a purchase those
 * pages cannot make. Only `/games/coins` imports this. P94b's checkout
 * otherwise: a saved card is charged at once; a new card (or a bank challenge)
 * is confirmed in Stripe Elements, and the coins arrive with Stripe's webhook.
 */

import { Elements } from '@stripe/react-stripe-js';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Select } from '@jeiger/ui';
import type { CoinPurchaseResult, PaymentMethod, PricedCoinPack } from '@jeiger/contracts';

import { buyCoinPack } from '@/actions/virtual-goods.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { useKeyedDispatch } from '@/components/virtual-goods/economy-forms';
import { ConfirmPack } from '@/components/wallet/wallet-checkout';
import { stripeFor } from '@/lib/client/stripe';
import { COINS_PATH, withOutcome } from '@/lib/virtual-goods-view';

const NEW_CARD = 'new';

/** A coin pack, bought with money (P102b): a saved card at once, or Stripe Elements. */
export function CoinPackCheckout({
  pack,
  price,
  csrf,
  methods,
  publishableKey,
}: {
  readonly pack: PricedCoinPack;
  /** The pack's price, already formatted by the page. */
  readonly price: string;
  readonly csrf: string;
  /** Saved methods, the preferred one first; empty offers only a new card. */
  readonly methods: readonly PaymentMethod[];
  /** `undefined` on a deployment with no Stripe key. */
  readonly publishableKey: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('virtualGoods.coins');
  const tw = useTranslations('wallet');
  const [method, setMethod] = useState<string>(methods[0]?.id ?? NEW_CARD);
  const { result, pending, onSubmit } = useKeyedDispatch<CoinPurchaseResult>(buyCoinPack);

  const clientSecret = result?.ok === true ? result.data.clientSecret : null;
  if (clientSecret !== null) {
    return publishableKey === undefined ? (
      <p className="text-sm text-foreground-muted" data-testid="coins-no-stripe">
        {tw('noStripe')}
      </p>
    ) : (
      <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret }}>
        <ConfirmPack price={price} donePath={withOutcome(COINS_PATH, 'pending')} />
      </Elements>
    );
  }

  const cards = methods.map((saved) => ({
    value: saved.id,
    label: tw('card.saved', { brand: saved.brand ?? saved.kind, last4: saved.last4 ?? '····' }),
  }));

  return (
    <form
      onSubmit={(event) => onSubmit(event, `${pack.code}:${method}`)}
      className="flex flex-col gap-2"
      data-testid="coins-pack-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="pack" value={pack.code} />
      {cards.length === 0 ? (
        <input type="hidden" name="paymentMethodId" value={NEW_CARD} />
      ) : (
        <Select
          name="paymentMethodId"
          label={tw('card.label')}
          value={method}
          onChange={setMethod}
          options={[...cards, { value: NEW_CARD, label: tw('card.new') }]}
        />
      )}
      <FormError result={result} />
      <Button type="submit" loading={pending} data-testid="coins-buy">
        {t('buy', { coins: pack.coins, price })}
      </Button>
    </form>
  );
}
