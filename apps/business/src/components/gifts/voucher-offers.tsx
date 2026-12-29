/**
 * "Vouchers you sell" on the Gifts page (TASK-338 · `PAY-4`).
 *
 * A business writes a deal or a gift certificate, submits it, and the platform
 * reviews it before anybody can buy it. What was approved is what is sold: an
 * offer cannot be edited after it is submitted, only paused or ended.
 *
 * While the platform has not opened vouchers (`rules` null) the panel says so
 * and offers no form that would be refused.
 */

import { getLocale, getTranslations } from 'next-intl/server';
import type { VoucherOfferList } from '@jeiger/contracts';
import { Badge, Input, formatMoney } from '@jeiger/ui';

import {
  createVoucherOfferAction,
  endVoucherOfferAction,
  pauseVoucherOfferAction,
  resumeVoucherOfferAction,
  submitVoucherOfferAction,
  withdrawVoucherOfferAction,
} from '@/actions/gift.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import type { ReadResult } from '@/lib/server/read';
import { VOUCHER_OFFER_MOVES } from '@/lib/voucher-offer-form';

const MOVE_ACTIONS = {
  submit: submitVoucherOfferAction,
  withdraw: withdrawVoucherOfferAction,
  pause: pauseVoucherOfferAction,
  resume: resumeVoucherOfferAction,
  end: endVoucherOfferAction,
} as const;

const AREA = 'w-full rounded-md border border-border bg-surface px-3 py-2 text-sm';

export async function VoucherOffers({
  businessId,
  offers,
  csrfField,
}: {
  readonly businessId: string;
  readonly offers: ReadResult<VoucherOfferList>;
  readonly csrfField: React.ReactNode;
}): Promise<React.JSX.Element> {
  const [t, locale] = await Promise.all([getTranslations('gifts.vouchers'), getLocale()]);
  if (!offers.ok) {
    return (
      <Panel title={t('title')}>
        <ReadNotice reason={offers.reason} />
      </Panel>
    );
  }
  const { rules, items } = offers.data;
  const dayOf = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));

  return (
    <Panel title={t('title')} description={t('hint')}>
      {items.length === 0 ? (
        <EmptyNotice>{rules === null ? t('closed') : t('none')}</EmptyNotice>
      ) : (
        <ul className="mb-6 divide-y divide-border" data-testid="voucher-offers">
          {items.map((offer) => (
            <li key={offer.id} className="flex flex-col gap-2 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{offer.title}</span>
                <Badge size="sm">{t(`kind.${offer.kind}`)}</Badge>
                <Badge size="sm" data-testid="voucher-offer-status">
                  {t(`status.${offer.status}`)}
                </Badge>
              </div>
              <p className="text-sm text-foreground-muted">
                {offer.kind === 'deal'
                  ? t('dealTerms', {
                      paid: formatMoney(offer.paidMinor, offer.currency, locale),
                      face: formatMoney(offer.faceMinor, offer.currency, locale),
                      ends: offer.promoEndsAt === null ? '—' : dayOf(offer.promoEndsAt),
                    })
                  : t('certificateTerms', {
                      paid: formatMoney(offer.paidMinor, offer.currency, locale),
                    })}{' '}
                {offer.quantityCap === null
                  ? t('sold', { sold: offer.soldCount })
                  : t('soldOf', { sold: offer.soldCount, cap: offer.quantityCap })}
              </p>
              {offer.status === 'rejected' && offer.reviewNote !== null ? (
                <p className="text-sm text-danger">
                  {t('rejectedBecause', { note: offer.reviewNote })}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {VOUCHER_OFFER_MOVES[offer.status].map((move) => (
                  <ActionForm
                    key={move}
                    action={MOVE_ACTIONS[move]}
                    csrfField={csrfField}
                    hidden={{ businessId, offerId: offer.id }}
                    className="inline"
                  >
                    <Submit
                      size="sm"
                      variant={move === 'submit' || move === 'resume' ? 'primary' : 'ghost'}
                    >
                      {t(`move.${move}`)}
                    </Submit>
                  </ActionForm>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}

      {rules === null ? (
        items.length === 0 ? null : (
          <p className="text-sm text-foreground-muted">{t('closed')}</p>
        )
      ) : (
        <ActionForm
          action={createVoucherOfferAction}
          csrfField={csrfField}
          hidden={{ businessId }}
          success={t('saved')}
          label={t('new')}
        >
          <h3 className="type-label">{t('new')}</h3>
          <label className="block space-y-1.5">
            <span className="type-label block">{t('fields.kind')}</span>
            <select name="kind" defaultValue="deal" className={AREA}>
              <option value="deal">{t('kind.deal')}</option>
              <option value="gift_certificate">{t('kind.gift_certificate')}</option>
            </select>
          </label>
          <Input name="title" label={t('fields.title')} maxLength={120} required />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              name="currency"
              label={t('fields.currency')}
              defaultValue="USD"
              maxLength={3}
              required
            />
            <Input name="paid" label={t('fields.paid')} inputMode="decimal" required />
            <Input name="face" label={t('fields.face')} inputMode="decimal" />
            <Input name="promoEnds" type="date" label={t('fields.promoEnds')} />
            <Input name="quantityCap" label={t('fields.quantityCap')} inputMode="numeric" />
          </div>
          <label className="block space-y-1.5">
            <span className="type-label block">{t('fields.finePrint')}</span>
            <textarea name="finePrint" rows={3} maxLength={2000} className={AREA} />
          </label>
          <p className="text-sm text-foreground-muted">
            {t('limits', {
              discount: rules.maxDiscountPercent,
              minDays: rules.promoMinDays,
              maxDays: rules.promoMaxDays,
            })}
          </p>
          <Submit>{t('saveDraft')}</Submit>
        </ActionForm>
      )}
    </Panel>
  );
}
