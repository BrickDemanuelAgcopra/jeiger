'use client';

/**
 * Offer an organization an enterprise contract, or change an offer (P101j ·
 * `ADS-3` over P101c's `POST`/`PUT /admin/ads/contracts`; feature map §39
 * "Enterprise contract manager, custom pricing, invoicing terms").
 *
 * The term is **whole months** (q975), so the dates are month boxes: the
 * first of the start month to the last of the end month. A line is one
 * product, priced the ways the catalogue lets it be (`pricingsOf`), with a
 * daily cap exactly when it is metered, over the locations it names — none
 * ticked is every active location. Amounts are typed in the contract's
 * currency and read in its exponent by the action, never here. The lines are
 * posted as one JSON field and every refusal lands on its row.
 */

import { useState } from 'react';
import {
  AD_CONTRACT_LINE_PROBLEMS,
  AD_CONTRACT_MAX_NET_DAYS,
  AD_INVOICE_PERIODS,
  type AdContract,
  type EnterpriseAdProduct,
  type EnterprisePricing,
} from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { saveContractAction } from '@/actions/enterprise-ads.actions';
import { FormMessage } from '@/components/form-message';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  OFFERABLE_PRODUCTS,
  PRICING_LABELS,
  PRODUCT_LABELS,
  amountText,
  monthOf,
  pricingMetered,
  pricingsOf,
} from '@/lib/enterprise-ads-consoles';

interface LineDraft {
  readonly key: string;
  readonly product: EnterpriseAdProduct;
  readonly pricing: EnterprisePricing;
  readonly price: string;
  readonly cap: string;
  readonly locationIds: readonly string[];
}

const PROBLEM_TEXT: Readonly<Record<(typeof AD_CONTRACT_LINE_PROBLEMS)[number], string>> = {
  no_adapter: 'Nothing can serve this product yet, so it cannot be sold.',
  pricing_not_offered: 'This product is not sold that way.',
  cap_required: 'A metered line needs a daily cap.',
  cap_not_metered: 'A flat monthly line has no daily cap.',
  duplicate_location: 'A location is named twice.',
};

const SELECT = 'rounded-md border border-border bg-surface px-3 py-2 text-sm';

let nextKey = 0;
function freshKey(): string {
  nextKey += 1;
  return `line-${String(nextKey)}`;
}

function draftsOf(contract: AdContract | undefined): LineDraft[] {
  if (contract === undefined) {
    const product = OFFERABLE_PRODUCTS[0] ?? 'showcase';
    return [
      {
        key: freshKey(),
        product,
        pricing: pricingsOf(product)[0] ?? 'cpc',
        price: '',
        cap: '',
        locationIds: [],
      },
    ];
  }
  return contract.lines.map((line) => ({
    key: line.id,
    product: line.product,
    pricing: line.pricing,
    price: amountText(line.priceMinor, contract.currency),
    cap: line.dailyCapMinor === null ? '' : amountText(line.dailyCapMinor, contract.currency),
    locationIds: line.locationIds,
  }));
}

export function ContractForm({
  organizationId,
  locations,
  contract,
  zones,
  csrfField,
}: {
  readonly organizationId: string;
  /** The organization's active locations, labelled. */
  readonly locations: readonly { readonly id: string; readonly label: string }[];
  /** The offer being changed; absent to offer a new one. */
  readonly contract?: AdContract;
  /** The IANA zones, read on the server so both renders draw the same list. */
  readonly zones: readonly string[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm<never>(saveContractAction);
  const [lines, setLines] = useState<LineDraft[]>(() => draftsOf(contract));
  const errorAt = (path: string): string | undefined => fieldErrorOf(result, path);
  const rowErrors = (index: number): string[] =>
    result === undefined || result.ok
      ? []
      : result.fieldErrors
          .filter((error) => error.path === `lines.${String(index)}`)
          .map((error) =>
            (AD_CONTRACT_LINE_PROBLEMS as readonly string[]).includes(error.message)
              ? PROBLEM_TEXT[error.message as keyof typeof PROBLEM_TEXT]
              : error.message,
          );
  const setLine = (index: number, change: Partial<LineDraft>): void =>
    setLines(lines.map((line, at) => (at === index ? { ...line, ...change } : line)));
  const unused = OFFERABLE_PRODUCTS.filter(
    (product) => !lines.some((line) => line.product === product),
  );

  return (
    <form
      {...formProps}
      className="space-y-5"
      aria-label={contract === undefined ? 'Offer a contract' : 'Change the offer'}
    >
      {csrfField}
      <input type="hidden" name="organizationId" value={organizationId} />
      {contract === undefined ? null : (
        <>
          <input type="hidden" name="contractId" value={contract.id} />
          <input type="hidden" name="from" value={contract.status} />
        </>
      )}
      <input
        type="hidden"
        name="lines"
        value={JSON.stringify(
          lines.map((line) => ({
            product: line.product,
            pricing: line.pricing,
            price: line.price,
            cap: pricingMetered(line.pricing) ? line.cap : '',
            locationIds: line.locationIds,
          })),
        )}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          name="currency"
          label="Currency"
          hint="Three letters. Every price on the contract is in it."
          maxLength={3}
          defaultValue={contract?.currency ?? 'GBP'}
          error={errorAt('currency')}
          required
        />
        <div className="space-y-1 text-sm">
          <label htmlFor="contract-timezone" className="block type-label">
            Time zone
          </label>
          <select
            id="contract-timezone"
            name="timezone"
            defaultValue={contract?.timezone ?? 'Europe/London'}
            className={SELECT}
          >
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
          <p className="text-xs text-foreground-muted">
            The contract’s days, months and due dates.
          </p>
        </div>
        <Input
          type="month"
          name="startsOn"
          label="First month"
          defaultValue={monthOf(contract?.startsOn ?? null)}
          error={errorAt('startsOn')}
          required
        />
        <Input
          type="month"
          name="endsOn"
          label="Last month"
          hint="Leave empty for a contract that runs until it is ended."
          defaultValue={monthOf(contract?.endsOn ?? null)}
          error={errorAt('endsOn')}
        />
        <fieldset className="space-y-1 text-sm">
          <legend className="type-label">Invoiced</legend>
          {AD_INVOICE_PERIODS.map((period) => (
            <label key={period} className="flex items-center gap-2">
              <input
                type="radio"
                name="invoicePeriod"
                value={period}
                defaultChecked={(contract?.invoicePeriod ?? 'monthly') === period}
              />
              <span>{period === 'daily' ? 'Daily' : 'Monthly'}</span>
            </label>
          ))}
        </fieldset>
        <Input
          type="number"
          name="netDays"
          label="Net days"
          hint={`Days after a period closes that its invoice is charged, up to ${String(AD_CONTRACT_MAX_NET_DAYS)}.`}
          min={0}
          max={AD_CONTRACT_MAX_NET_DAYS}
          defaultValue={String(contract?.netDays ?? 30)}
          error={errorAt('netDays')}
          required
        />
      </div>
      <Input
        name="note"
        label="Note to the organization"
        maxLength={500}
        defaultValue={contract?.note ?? ''}
        error={errorAt('note')}
      />

      <fieldset className="space-y-3">
        <legend className="type-label">Lines</legend>
        {lines.map((line, index) => {
          const position = index + 1;
          const errors = rowErrors(index);
          return (
            <fieldset
              key={line.key}
              className="space-y-3 rounded-md border border-border p-3"
              data-testid={`contract-line-${String(position)}`}
            >
              <legend className="px-1 text-sm font-medium">Line {position}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1 text-sm">
                  <label htmlFor={`${line.key}-product`} className="block type-label">
                    Product
                  </label>
                  <select
                    id={`${line.key}-product`}
                    value={line.product}
                    onChange={(event) => {
                      const product = event.target.value as EnterpriseAdProduct;
                      const offered = pricingsOf(product);
                      setLine(index, {
                        product,
                        pricing: offered.includes(line.pricing)
                          ? line.pricing
                          : (offered[0] ?? line.pricing),
                      });
                    }}
                    className={SELECT}
                  >
                    {OFFERABLE_PRODUCTS.map((product) => (
                      <option key={product} value={product}>
                        {PRODUCT_LABELS[product]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1 text-sm">
                  <label htmlFor={`${line.key}-pricing`} className="block type-label">
                    Pricing
                  </label>
                  <select
                    id={`${line.key}-pricing`}
                    value={line.pricing}
                    onChange={(event) =>
                      setLine(index, { pricing: event.target.value as EnterprisePricing })
                    }
                    className={SELECT}
                  >
                    {pricingsOf(line.product).map((pricing) => (
                      <option key={pricing} value={pricing}>
                        {PRICING_LABELS[pricing]}
                      </option>
                    ))}
                  </select>
                </div>
                <Input
                  label="Price"
                  hint="In the contract’s currency, e.g. 0.45."
                  value={line.price}
                  onChange={(event) => setLine(index, { price: event.target.value })}
                  error={errorAt(`lines.${String(index)}.priceMinor`)}
                  inputMode="decimal"
                />
                {pricingMetered(line.pricing) ? (
                  <Input
                    label="Daily cap"
                    hint="The most this line’s campaigns spend in one day."
                    value={line.cap}
                    onChange={(event) => setLine(index, { cap: event.target.value })}
                    error={errorAt(`lines.${String(index)}.dailyCapMinor`)}
                    inputMode="decimal"
                  />
                ) : null}
              </div>
              {locations.length === 0 ? null : (
                <fieldset className="space-y-1 text-sm">
                  <legend className="type-label">Locations</legend>
                  <p className="text-xs text-foreground-muted">
                    None ticked covers every active location.
                  </p>
                  {locations.map((location) => (
                    <label key={location.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={line.locationIds.includes(location.id)}
                        onChange={(event) =>
                          setLine(index, {
                            locationIds: event.target.checked
                              ? [...line.locationIds, location.id]
                              : line.locationIds.filter((id) => id !== location.id),
                          })
                        }
                      />
                      <span>{location.label}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              {errors.length === 0 ? null : (
                <ul role="alert" className="list-disc pl-5 text-sm text-danger">
                  {errors.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              )}
              {lines.length > 1 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setLines(lines.filter((_, at) => at !== index))}
                >
                  Remove line {position}
                </Button>
              ) : null}
            </fieldset>
          );
        })}
        {unused.length === 0 ? null : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              const product = unused[0] ?? 'showcase';
              setLines([
                ...lines,
                {
                  key: freshKey(),
                  product,
                  pricing: pricingsOf(product)[0] ?? 'cpc',
                  price: '',
                  cap: '',
                  locationIds: [],
                },
              ]);
            }}
            data-testid="contract-add-line"
          >
            Add a line
          </Button>
        )}
        {fieldErrorOf(result, 'lines') === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {fieldErrorOf(result, 'lines')}
          </p>
        )}
      </fieldset>

      <FormMessage state={result} />
      <Button type="submit" loading={pending} data-testid="contract-save">
        {contract === undefined ? 'Offer the contract' : 'Save the offer'}
      </Button>
    </form>
  );
}
