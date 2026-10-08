'use client';

/**
 * White-label Brands' forms and buttons (TASK-107e · `MON-4`). Each control is
 * drawn from the contracts' tables (`lib/brand-consoles.ts`), so a press the
 * service would refuse is not offered; the service still judges it, and its
 * refusal is shown here. Forms whose refusal is expected dispatch from
 * `onSubmit` (`useKeptForm`, P88e) and keep their boxes.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import type {
  Brand,
  BrandAction,
  BrandDomain,
  BrandOperatorSetting,
  BrandSetting,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  addBrandDomainAction,
  createBrandAction,
  removeBrandDomainAction,
  retryBrandPayoutAction,
  saveBrandFeaturesAction,
  saveBrandSettingAction,
  transitionBrandAction,
  updateBrandAction,
  verifyBrandDomainAction,
  type BrandSaved,
} from '@/actions/brands.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  BRAND_ACTION_LABELS,
  THEME_SETTING_LABELS,
  brandReasonNeededFor,
  domainVerifiable,
  themeTextOf,
} from '@/lib/brand-consoles';

type Result = ActionResult<BrandSaved> | undefined;

/**
 * Register a brand, or edit its name and default country (the slug and the
 * operator never change). `operators` are the `brand`-kind partners a brand
 * may be registered for.
 */
export function BrandForm({
  brand,
  operators,
  csrfField,
}: {
  /** Absent to register a new one. */
  readonly brand?: Brand;
  readonly operators?: readonly { readonly id: string; readonly label: string }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const creating = brand === undefined;
  const { result, pending, formProps } = useKeptForm(
    creating ? createBrandAction : updateBrandAction,
  );
  const id = creating ? 'new-brand' : `brand-${brand.id}`;
  return (
    <form
      {...formProps}
      className="space-y-4"
      aria-label={creating ? 'Register a brand' : `Edit ${brand.name}`}
    >
      {csrfField}
      {creating ? null : <input type="hidden" name="brandId" value={brand.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        {creating ? (
          <>
            <Input
              id={`${id}-slug`}
              name="slug"
              label="Slug"
              mono
              required
              maxLength={64}
              hint="Its brand:<slug> settings scope and the brand header’s value. Never changes, and is never reused."
              error={fieldErrorOf(result, 'slug')}
            />
            <Select
              id={`${id}-operator`}
              name="operatorPartnerId"
              label="Operator partner"
              options={(operators ?? []).map((operator) => ({
                value: operator.id,
                label: operator.label,
              }))}
              hint={selectError(
                fieldErrorOf(result, 'operatorPartnerId'),
                'The brand partner that runs the storefront from its business dashboard.',
              )}
            />
          </>
        ) : null}
        <Input
          id={`${id}-name`}
          name="name"
          label="Name"
          required
          maxLength={120}
          defaultValue={brand?.name}
          error={fieldErrorOf(result, 'name')}
        />
        <Input
          id={`${id}-country`}
          name="defaultCountry"
          label="Default country"
          mono
          required
          maxLength={2}
          defaultValue={brand?.defaultCountry}
          hint="Where it is sold first, e.g. GB. A reporting default, never a gate."
          error={fieldErrorOf(result, 'defaultCountry')}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          {creating ? 'Register brand' : 'Save brand'}
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

/**
 * The moves `brandMovesToDraw` offers. One form, so the reason box (needed to
 * suspend or retire, `brandActionNeedsReason`) goes with any press.
 */
export function BrandControls({
  brandId,
  actions,
  csrfField,
}: {
  readonly brandId: string;
  readonly actions: readonly BrandAction[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element | null {
  const { result, pending, formProps } = useKeptForm(transitionBrandAction);
  if (actions.length === 0) return null;
  const needing = brandReasonNeededFor(actions);
  return (
    <form {...formProps} className="space-y-3" aria-label="Brand standing">
      {csrfField}
      <input type="hidden" name="brandId" value={brandId} />
      {needing.length > 0 ? (
        <TextareaField
          id={`standing-${brandId}-reason`}
          name="reason"
          label="Reason"
          rows={2}
          maxLength={1000}
          hint={`Needed to ${needing
            .map((action) => BRAND_ACTION_LABELS[action].label.toLowerCase())
            .join(' or ')}. Kept on the brand and in the audit log.`}
          error={fieldErrorOf(result, 'reason')}
        />
      ) : null}
      <ul className="space-y-2">
        {actions.map((action) => (
          <li key={action} className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              name="action"
              value={action}
              size="sm"
              variant={action === 'suspend' || action === 'retire' ? 'secondary' : 'primary'}
              loading={pending}
            >
              {BRAND_ACTION_LABELS[action].label}
            </Button>
            <span className="text-sm text-foreground-muted">
              {BRAND_ACTION_LABELS[action].effect}
            </span>
          </li>
        ))}
      </ul>
      <FormMessage state={result} />
    </form>
  );
}

/** Claim a hostname for the brand. */
export function DomainForm({
  brandId,
  csrfField,
}: {
  readonly brandId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(addBrandDomainAction);
  return (
    <form {...formProps} className="space-y-3" aria-label="Claim a domain">
      {csrfField}
      <input type="hidden" name="brandId" value={brandId} />
      <Input
        id={`domain-${brandId}-hostname`}
        name="hostname"
        label="Hostname"
        mono
        required
        maxLength={253}
        hint="e.g. date.example.com — no scheme, port or path. An internationalised name in its xn-- form."
        error={fieldErrorOf(result, 'hostname')}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Claim domain
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

/** Verify a pending domain, and give any domain up. */
export function DomainControls({
  domain,
  csrfField,
}: {
  readonly domain: BrandDomain;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [verified, verify, verifying] = useActionState<Result, FormData>(
    verifyBrandDomainAction,
    undefined,
  );
  const [removed, remove, removing] = useActionState<Result, FormData>(
    removeBrandDomainAction,
    undefined,
  );
  return (
    <div className="flex flex-wrap items-start gap-3">
      {domainVerifiable(domain.state) ? (
        <form action={verify} aria-label={`Verify ${domain.hostname}`} className="space-y-1">
          {csrfField}
          <input type="hidden" name="brandId" value={domain.brandId} />
          <input type="hidden" name="domainId" value={domain.id} />
          <Button type="submit" size="sm" loading={verifying}>
            Verify
          </Button>
          <FormMessage state={verified} />
        </form>
      ) : null}
      <form action={remove} aria-label={`Remove ${domain.hostname}`} className="space-y-1">
        {csrfField}
        <input type="hidden" name="brandId" value={domain.brandId} />
        <input type="hidden" name="domainId" value={domain.id} />
        <Button type="submit" size="sm" variant="secondary" loading={removing}>
          Remove
        </Button>
        <FormMessage state={removed} />
      </form>
    </div>
  );
}

/**
 * One theme setting: its box shows the brand's own value, or the core's when
 * it has none; Save writes a brand row, and "Use JEIGER's value" removes it.
 */
export function ThemeSettingForm({
  brandId,
  setting,
  csrfField,
}: {
  readonly brandId: string;
  readonly setting: BrandSetting;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(saveBrandSettingAction);
  const key: BrandOperatorSetting = setting.key;
  const words = THEME_SETTING_LABELS[key];
  const id = `theme-${brandId}-${key.replaceAll('.', '-')}`;
  const value = themeTextOf(key, setting.value);
  return (
    <form {...formProps} className="space-y-2" aria-label={`Theme: ${words.label}`}>
      {csrfField}
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="key" value={key} />
      {key === 'site.brand_colors' ? (
        <TextareaField
          id={id}
          name="value"
          label={words.label}
          rows={3}
          mono
          defaultValue={value}
          hint={words.hint}
          error={fieldErrorOf(result, 'value')}
        />
      ) : (
        <Input
          id={id}
          name="value"
          label={words.label}
          mono={key !== 'site.name'}
          defaultValue={value}
          hint={words.hint}
          error={fieldErrorOf(result, 'value')}
        />
      )}
      <p className="type-caption text-foreground-muted">
        {setting.overridden
          ? 'This brand’s own value.'
          : 'JEIGER’s value shows: the brand has none of its own.'}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" name="intent" value="save" size="sm" loading={pending}>
          Save {words.label.toLowerCase()}
        </Button>
        {setting.overridden ? (
          <Button
            type="submit"
            name="intent"
            value="reset"
            size="sm"
            variant="secondary"
            loading={pending}
          >
            Use JEIGER’s value
          </Button>
        ) : null}
        <FormMessage state={result} />
      </div>
    </form>
  );
}

/**
 * The feature set: every catalogued flag, ticked when it is off on the
 * brand's storefront. A feature set only subtracts (PRD §12 q1175), so a flag
 * already off for everyone says so.
 */
export function FeatureSetForm({
  brandId,
  flags,
  disabled,
  csrfField,
}: {
  readonly brandId: string;
  readonly flags: readonly {
    readonly key: string;
    readonly description: string;
    readonly offEverywhere: boolean;
  }[];
  readonly disabled: readonly string[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(saveBrandFeaturesAction);
  const error = fieldErrorOf(result, 'disabled');
  return (
    <form {...formProps} className="space-y-3" aria-label="Feature set">
      {csrfField}
      <input type="hidden" name="brandId" value={brandId} />
      <fieldset
        className="grid gap-2 rounded-card border border-border p-3"
        aria-describedby={error === undefined ? undefined : `features-${brandId}-error`}
      >
        <legend className="px-1 text-sm">Switched off on this storefront</legend>
        <ul className="grid gap-2 sm:grid-cols-2">
          {flags.map((flag) => (
            <li key={flag.key} className="grid gap-0.5 text-sm">
              <label className="flex items-center gap-2 font-mono">
                <input
                  type="checkbox"
                  name="disabled"
                  value={flag.key}
                  defaultChecked={disabled.includes(flag.key)}
                  aria-describedby={`feature-${brandId}-${flag.key}`}
                />
                {flag.key}
              </label>
              <span id={`feature-${brandId}-${flag.key}`} className="pl-6 text-foreground-muted">
                {flag.description}
                {flag.offEverywhere ? ' Already off for everyone.' : ''}
              </span>
            </li>
          ))}
        </ul>
        {error === undefined ? null : (
          <span id={`features-${brandId}-error`} role="alert" className="type-caption text-danger">
            {error}
          </span>
        )}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Save feature set
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

/** Retry a failed operator payout with the same ledger row and transfer key. */
export function RetryBrandPayoutButton({
  payoutId,
  csrfField,
}: {
  readonly payoutId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, act, acting] = useActionState<Result, FormData>(retryBrandPayoutAction, undefined);
  return (
    <form action={act} className="space-y-2" aria-label="Retry this payout">
      {csrfField}
      <input type="hidden" name="payoutId" value={payoutId} />
      <p className="text-sm text-foreground-muted">
        The same ledger row and transfer key are used again, so a retry can never pay twice. Fix the
        cause first — the operator business’s payout account, or the partner’s standing.
      </p>
      <Button type="submit" size="sm" loading={acting}>
        Retry the payout
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
