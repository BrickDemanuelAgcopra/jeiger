'use client';

/**
 * What is on sale, as the organizer sets it (`RSVP-4`; P86c · TASK-086c;
 * feature map §14 row 5, Business/Organizer column "Configure"; ADR-104).
 *
 * ## Every rule this screen applies is the API's
 *
 * **There is no price floor or ceiling here**, because `ticket.price_limits`
 * ships **unset** (PRD §12 q645): a bound decides against the person setting
 * the price, so the shipped platform accepts any price the schema allows and
 * an operator who wants one writes a config row. A deployment that has one
 * refuses with `price_out_of_range`, and that refusal is shown rather than
 * predicted — this app does not read the key.
 *
 * A tier **with sales cannot be repriced** and a tier reaches `on_sale` only
 * while the organizer can be paid: both are sums and reads under the API's row
 * lock (`tier_has_sales`, `payouts_unavailable`), so both are refusals this
 * form renders and neither is a control it hides.
 *
 * ## Early bird is a second price on the same row
 *
 * Not a tier that closes, which would make "how many Standard tickets are
 * left" a sum over rows nobody can see is one product (ADR-104 §4). So the two
 * fields sit together and the buyer's page renders "£20 until Friday, then
 * £25" from one row.
 *
 * ## A percentage is typed as a percentage
 *
 * `applyCoupon` keeps `pct` in basis points, and the action converts; a
 * discount box asking for "1000" would be a form nobody could use.
 */

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input, Select, formatMoney } from '@jeiger/ui';
import { TICKET_TIER_STATUSES, type TicketPromo, type TicketTier } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import type { ActionResult } from '@/actions/action-result';
import {
  deleteTicketPromo,
  deleteTicketTier,
  saveTicketPromo,
  saveTicketTier,
} from '@/actions/ticket.actions';
import { EventFields } from '@/components/events/event-fields';
import { errorFor, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { isKnownRefusal } from '@/lib/refusal-copy';
import { TICKET_REFUSALS } from '@/lib/ticket-view';

export function TicketCatalogue({
  csrf,
  eventId,
  tiers,
  promos,
  locale,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly tiers: readonly TicketTier[];
  readonly promos: readonly TicketPromo[];
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.tickets');

  return (
    <div className="flex flex-col gap-10">
      <section aria-labelledby="tiers-heading" className={glassPanel({ className: 'gap-4' })}>
        <h2 id="tiers-heading" className="type-h3">
          {t('tiersHeading')}
        </h2>
        {tiers.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="tiers-empty">
            {t('tiersEmpty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {tiers.map((tier) => (
              <TierRow key={tier.id} csrf={csrf} eventId={eventId} tier={tier} locale={locale} />
            ))}
          </ul>
        )}
        <TierForm csrf={csrf} eventId={eventId} tier={null} />
      </section>

      <section aria-labelledby="promos-heading" className={glassPanel({ className: 'gap-4' })}>
        <h2 id="promos-heading" className="type-h3">
          {t('promosHeading')}
        </h2>
        {promos.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="promos-empty">
            {t('promosEmpty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {promos.map((promo) => (
              <PromoRow key={promo.id} csrf={csrf} eventId={eventId} promo={promo} />
            ))}
          </ul>
        )}
        <PromoForm csrf={csrf} eventId={eventId} tiers={tiers} />
      </section>
    </div>
  );
}

/* -------------------------------------------------------------------- tiers */

function TierRow({
  csrf,
  eventId,
  tier,
  locale,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly tier: TicketTier;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.tickets');
  const [editing, setEditing] = useState(false);

  return (
    <li className="flex flex-col gap-3 rounded-lg border border-border p-4" data-testid="tier-card">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1 font-medium">{tier.name}</span>
        <span className="tabular-nums">{formatMoney(tier.priceMinor, tier.currency, locale)}</span>
        <Badge size="sm" data-testid="tier-status">
          {t(`status.${tier.status}`)}
        </Badge>
      </div>
      <p className="text-xs text-foreground-muted" data-testid="tier-sold">
        {t('sold', { n: tier.soldCount })}
        {tier.remaining === null ? '' : ` · ${t('remaining', { n: tier.remaining })}`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-expanded={editing}
          onClick={() => setEditing((value) => !value)}
          data-testid="tier-edit"
        >
          {t('edit')}
        </Button>
        <DeleteForm
          csrf={csrf}
          eventId={eventId}
          name="tierId"
          id={tier.id}
          action={deleteTicketTier}
          label={t('delete')}
          testId="tier-delete"
        />
      </div>
      {editing ? <TierForm csrf={csrf} eventId={eventId} tier={tier} /> : null}
    </li>
  );
}

/** `datetime-local` wants `YYYY-MM-DDTHH:mm`; an instant is trimmed to it. */
function localValue(iso: string | null): string {
  return iso === null ? '' : iso.slice(0, 16);
}

function TierForm({
  csrf,
  eventId,
  tier,
}: {
  readonly csrf: string;
  readonly eventId: string;
  /** `null` for the "add a tier" form at the foot of the list. */
  readonly tier: TicketTier | null;
}): React.JSX.Element {
  const t = useTranslations('events.tickets');
  const router = useRouter();
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(saveTicketTier, { resetOnSuccess: true });

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form
      {...formActionForm}
      className="flex flex-col gap-3 rounded-lg border border-border-muted p-4"
      aria-label={tier === null ? t('addTier') : t('editTier', { name: tier.name })}
      data-testid={tier === null ? 'tier-new-form' : 'tier-edit-form'}
    >
      <EventFields csrf={csrf} eventId={eventId} />
      {tier === null ? null : <input type="hidden" name="tierId" value={tier.id} />}

      <Input
        name="name"
        label={t('name')}
        defaultValue={tier?.name ?? ''}
        required
        error={errorFor(result, 'name')}
        data-testid="tier-name"
      />
      <Input
        name="description"
        label={t('description')}
        defaultValue={tier?.description ?? ''}
        error={errorFor(result, 'description')}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="price"
          type="number"
          step="0.01"
          min={0}
          label={t('price')}
          defaultValue={tier === null ? '' : (tier.priceMinor / 100).toFixed(2)}
          required
          error={errorFor(result, 'priceMinor')}
          data-testid="tier-price-input"
        />
        <Input
          name="quantity"
          type="number"
          min={1}
          label={t('quantity')}
          hint={t('quantityHint')}
          defaultValue={tier?.quantity ?? ''}
          error={errorFor(result, 'quantity')}
          data-testid="tier-quantity-input"
        />
        <Input
          name="earlyBirdPrice"
          type="number"
          step="0.01"
          min={0}
          label={t('earlyBirdPrice')}
          defaultValue={
            tier?.earlyBirdPriceMinor == null ? '' : (tier.earlyBirdPriceMinor / 100).toFixed(2)
          }
          error={errorFor(result, 'earlyBirdPriceMinor')}
        />
        <Input
          name="earlyBirdUntil"
          type="datetime-local"
          label={t('earlyBirdUntil')}
          defaultValue={localValue(tier?.earlyBirdUntil ?? null)}
          error={errorFor(result, 'earlyBirdUntil')}
        />
        <Input
          name="salesStartAt"
          type="datetime-local"
          label={t('salesStart')}
          defaultValue={localValue(tier?.salesStartAt ?? null)}
          error={errorFor(result, 'salesStartAt')}
        />
        <Input
          name="salesEndAt"
          type="datetime-local"
          label={t('salesEnd')}
          defaultValue={localValue(tier?.salesEndAt ?? null)}
          error={errorFor(result, 'salesEndAt')}
        />
        <Input
          name="maxPerOrder"
          type="number"
          min={1}
          max={100}
          label={t('maxPerOrder')}
          defaultValue={tier?.maxPerOrder ?? 10}
          error={errorFor(result, 'maxPerOrder')}
        />
        <Select
          name="status"
          label={t('statusLabel')}
          defaultValue={tier?.status ?? 'draft'}
          options={TICKET_TIER_STATUSES.map((value) => ({ value, label: t(`status.${value}`) }))}
          data-testid="tier-status-select"
        />
      </div>
      <input type="hidden" name="position" value={tier?.position ?? 0} />

      <Button
        type="submit"
        size="sm"
        loading={pending}
        className="self-start"
        data-testid="tier-save"
      >
        {tier === null ? t('addTier') : t('save')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

/* ------------------------------------------------------------------- promos */

function PromoRow({
  csrf,
  eventId,
  promo,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly promo: TicketPromo;
}): React.JSX.Element {
  const t = useTranslations('events.tickets');

  return (
    <li
      className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-4"
      data-testid="promo-card"
    >
      <code className="font-mono text-sm">{promo.code}</code>
      <span className="text-sm">
        {promo.kind === 'pct'
          ? t('pctOff', { pct: promo.value / 100 })
          : t('fixedOff', { amount: (promo.value / 100).toFixed(2) })}
      </span>
      <span className="text-xs text-foreground-muted" data-testid="promo-used">
        {t('redeemed', {
          n: promo.redeemedCount,
          max: promo.maxRedemptions ?? 0,
          // `maxRedemptions: null` is unlimited; the message picks its own
          // wording on `max`, so an unlimited code never reads "0 of 0".
        })}
      </span>
      {promo.active ? null : <Badge size="sm">{t('inactive')}</Badge>}
      <DeleteForm
        csrf={csrf}
        eventId={eventId}
        name="promoId"
        id={promo.id}
        action={deleteTicketPromo}
        label={t('delete')}
        testId="promo-delete"
      />
    </li>
  );
}

function PromoForm({
  csrf,
  eventId,
  tiers,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly tiers: readonly TicketTier[];
}): React.JSX.Element {
  const t = useTranslations('events.tickets');
  const router = useRouter();
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(saveTicketPromo, { resetOnSuccess: true });

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form
      {...formActionForm}
      className="flex flex-col gap-3 rounded-lg border border-border-muted p-4"
      aria-label={t('addPromo')}
      data-testid="promo-new-form"
    >
      <EventFields csrf={csrf} eventId={eventId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="code"
          label={t('code')}
          hint={t('codeHint')}
          required
          autoComplete="off"
          error={errorFor(result, 'code')}
          data-testid="promo-code-input"
        />
        <Select
          name="kind"
          label={t('kind')}
          defaultValue="pct"
          options={[
            { value: 'pct', label: t('kindPct') },
            { value: 'fixed', label: t('kindFixed') },
          ]}
        />
        <Input
          name="value"
          type="number"
          step="0.01"
          min={0}
          label={t('value')}
          hint={t('valueHint')}
          required
          error={errorFor(result, 'value')}
          data-testid="promo-value"
        />
        <Input
          name="maxRedemptions"
          type="number"
          min={1}
          label={t('maxRedemptions')}
          hint={t('maxRedemptionsHint')}
          error={errorFor(result, 'maxRedemptions')}
        />
        <Input
          name="maxPerUser"
          type="number"
          min={1}
          max={100}
          label={t('maxPerUser')}
          defaultValue={1}
          error={errorFor(result, 'maxPerUser')}
        />
        <Input
          name="expiresAt"
          type="datetime-local"
          label={t('expires')}
          error={errorFor(result, 'expiresAt')}
        />
      </div>

      {tiers.length === 0 ? null : (
        <fieldset className="flex flex-col gap-1">
          <legend className="type-label">{t('appliesTo')}</legend>
          <p className="text-xs text-foreground-muted">{t('appliesToHint')}</p>
          {tiers.map((tier) => (
            <label key={tier.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="tierId" value={tier.id} />
              {tier.name}
            </label>
          ))}
        </fieldset>
      )}

      <input type="hidden" name="active" value="true" />
      <Button
        type="submit"
        size="sm"
        loading={pending}
        className="self-start"
        data-testid="promo-save"
      >
        {t('addPromo')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

/* ------------------------------------------------------------------ shared */

type DeleteAction = (
  previous: ActionResult<null> | undefined,
  form: FormData,
) => Promise<ActionResult<null>>;

function DeleteForm({
  csrf,
  eventId,
  name,
  id,
  action,
  label,
  testId,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly name: 'tierId' | 'promoId';
  readonly id: string;
  readonly action: DeleteAction;
  readonly label: string;
  readonly testId: string;
}): React.JSX.Element {
  const router = useRouter();
  const [result, formAction, pending] = useActionState(action, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form action={formAction}>
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name={name} value={id} />
      <Button type="submit" variant="ghost" size="sm" loading={pending} data-testid={testId}>
        {label}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.tickets');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(TICKET_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="catalogue-refusal">
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}
