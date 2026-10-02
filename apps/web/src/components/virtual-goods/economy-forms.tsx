'use client';

/**
 * The shop's and the inventory's forms (P102c · TASK-102c · `RPS-8`). The
 * coin-pack checkout is `coin-pack-checkout.tsx`, apart, because it loads
 * Stripe; nothing here may import `@stripe/*` (a unit test reads this file).
 *
 * Each dispatches from `onSubmit` rather than `<form action>`: React 19 resets
 * a form when its action settles, and a refused gift must not forget who it
 * was for (P88e). The idempotency key is minted when the person presses the
 * button and kept for a retry of the **same** choice; a different choice (a
 * different recipient, a different card) is a new decision and a new key
 * (P56).
 */

import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useRef, useState } from 'react';
import { Button, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { buyItem, equipItem, giftItem } from '@/actions/virtual-goods.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export type Action<T> = (
  previous: ActionResult<T> | undefined,
  form: FormData,
) => Promise<ActionResult<T>>;

/** One submit, keyed by the decision it carries (`choice`): the same choice keeps its key. */
export function useKeyedDispatch<T>(action: Action<T>) {
  const key = useRef<{ choice: string; value: string } | null>(null);
  const [result, dispatch, pending] = useActionState<ActionResult<T> | undefined, FormData>(
    action,
    IDLE,
  );
  const onSubmit = (event: React.FormEvent<HTMLFormElement>, choice: string): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (key.current?.choice !== choice) {
      key.current = { choice, value: crypto.randomUUID() };
    }
    data.set('idempotencyKey', key.current.value);
    startTransition(() => dispatch(data));
  };
  return { result, dispatch, pending, onSubmit };
}

export function BuyItemForm({
  itemId,
  label,
  csrf,
}: {
  readonly itemId: string;
  /** "Buy for 300 coins", already worded by the page. */
  readonly label: string;
  readonly csrf: string;
}): React.JSX.Element {
  const { result, pending, onSubmit } = useKeyedDispatch(buyItem);
  return (
    <form
      onSubmit={(event) => onSubmit(event, itemId)}
      className="flex flex-col gap-2"
      data-testid="shop-buy-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="itemId" value={itemId} />
      <FormError result={result} />
      <Button type="submit" size="sm" loading={pending} data-testid="shop-buy">
        {label}
      </Button>
    </form>
  );
}

export interface GiftRecipient {
  readonly userId: string;
  readonly name: string;
}

export function GiftItemForm({
  itemId,
  recipients,
  label,
  csrf,
}: {
  readonly itemId: string;
  readonly recipients: readonly GiftRecipient[];
  readonly label: string;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('virtualGoods.gift');
  const [recipient, setRecipient] = useState<string>(recipients[0]?.userId ?? '');
  const { result, pending, onSubmit } = useKeyedDispatch(giftItem);
  return (
    <form
      onSubmit={(event) => onSubmit(event, `${itemId}:${recipient}`)}
      className="flex flex-col gap-3"
      data-testid="gift-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="itemId" value={itemId} />
      <Select
        name="recipientUserId"
        label={t('recipient')}
        value={recipient}
        onChange={setRecipient}
        options={recipients.map((person) => ({ value: person.userId, label: person.name }))}
      />
      <FormError result={result} />
      <Button type="submit" loading={pending} className="self-start" data-testid="gift-send">
        {label}
      </Button>
    </form>
  );
}

/** Equip an owned item into its slot, or — with no `itemId` — empty the slot. */
export function EquipForm({
  slot,
  itemId,
  label,
  csrf,
  variant = 'secondary',
}: {
  readonly slot: string;
  readonly itemId: string | null;
  /** Names the item: "Equip Phobos", "Take off Crown" (every card action labelled). */
  readonly label: string;
  readonly csrf: string;
  readonly variant?: 'secondary' | 'ghost';
}): React.JSX.Element {
  const [result, dispatch, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    equipItem,
    IDLE,
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => dispatch(data));
      }}
      className="flex flex-col gap-2"
      data-testid="equip-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="slot" value={slot} />
      <input type="hidden" name="itemId" value={itemId ?? ''} />
      <FormError result={result} />
      <Button type="submit" size="sm" variant={variant} loading={pending} data-testid="equip">
        {label}
      </Button>
    </form>
  );
}
