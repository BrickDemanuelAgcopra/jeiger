'use client';

/**
 * A visibility rule's seven dimensions (P90c · `CMS-1`; `CmsVisibilitySchema`,
 * ADR-116 §3, PRD §12 q733).
 *
 * The rule is `cmsVisibleTo`'s, and this screen explains it rather than
 * restating it: AND across dimensions, OR within one, an empty list constrains
 * nothing, flags are preconditions that must **all** be on, and a dimension a
 * viewer cannot answer does not match. Plans are chosen by **id** from the
 * plan catalogue — never typed as a name — and roles and flags from their
 * contracts catalogues, so a rule can name nothing that does not exist.
 */

import { useState } from 'react';
import {
  CMS_AUDIENCES,
  FEATURE_AUDIENCES,
  FLAG_KEYS,
  FLAG_PLATFORMS,
  ROLES,
  type CmsAudience,
  type CmsVisibility,
  type FieldError,
} from '@jeiger/contracts';

import { CheckList, SelectField } from '@/components/cms/fields';
import { cmsErrorAt } from '@/lib/cms-consoles';
import { parseCodeList } from '@/lib/cms-editing';

export interface VisibilityOptions {
  /** The plan catalogue, by id; empty when it could not be read. */
  readonly plans: readonly { readonly id: string; readonly name: string }[];
}

const AUDIENCE_LABELS: Readonly<Record<CmsAudience, string>> = {
  anyone: 'Anyone',
  signed_out: 'Signed-out visitors only',
  signed_in: 'Signed-in accounts only',
};

const ROLE_OPTIONS = ROLES.map((role) => ({ value: role.key, label: role.label }));
const FLAG_OPTIONS = FLAG_KEYS.map((flag) => ({ value: flag.key, label: flag.key }));

export function VisibilityEditor({
  rule,
  path,
  errors,
  options,
  onChange,
}: {
  readonly rule: CmsVisibility;
  /** The rule's body path, e.g. `items.3.visibility`. */
  readonly path: string;
  readonly errors: readonly FieldError[];
  readonly options: VisibilityOptions;
  readonly onChange: (rule: CmsVisibility) => void;
}): React.JSX.Element {
  // The countries field is typed as text; the rule keeps the parsed codes.
  const [countries, setCountries] = useState(rule.countries.join(', '));
  const countryError = errors.find(
    (error) => error.path === `${path}.countries` || error.path.startsWith(`${path}.countries.`),
  );
  const signedOut = rule.audience === 'signed_out';
  const knownPlans = new Set(options.plans.map((plan) => plan.id));
  const planOptions = [
    ...options.plans.map((plan) => ({ value: plan.id, label: plan.name })),
    // A plan id stored earlier that the catalogue no longer lists stays visible, so
    // saving an unrelated field does not silently drop it.
    ...rule.planIds
      .filter((id) => !knownPlans.has(id))
      .map((id) => ({ value: id, label: `${id} (not in the catalogue)` })),
  ];

  return (
    <fieldset className="grid gap-3 rounded-card border border-border p-3">
      <legend className="px-1 text-sm font-medium">Who sees this</legend>
      <p className="text-xs text-foreground-muted">
        Every dimension that is set must match; within one, any value matches. Leave a dimension
        empty to leave it out. Flags must all be on. A viewer the server cannot answer a dimension
        for (a signed-out visitor&apos;s plan, a request with no country) does not match it.
      </p>
      <SelectField
        label="Audience"
        path={`${path}.audience`}
        errors={errors}
        value={rule.audience}
        options={CMS_AUDIENCES.map((value) => ({ value, label: AUDIENCE_LABELS[value] }))}
        onChange={(audience) => {
          // The schema refuses a signed-out rule naming an account's facts (it
          // would match nobody), so switching to it clears them.
          onChange(
            audience === 'signed_out'
              ? { ...rule, audience, userTypes: [], roles: [], planIds: [] }
              : { ...rule, audience },
          );
        }}
      />
      {signedOut ? (
        <p className="text-xs text-foreground-muted">
          A signed-out visitor has no user type, role or plan, so those are not offered.
        </p>
      ) : (
        <>
          <CheckList
            legend="User types"
            path={`${path}.userTypes`}
            errors={errors}
            options={FEATURE_AUDIENCES.map((value) => ({ value, label: value }))}
            values={rule.userTypes}
            onChange={(userTypes) => {
              onChange({ ...rule, userTypes });
            }}
          />
          <CheckList
            legend="Roles (any of)"
            path={`${path}.roles`}
            errors={errors}
            options={ROLE_OPTIONS}
            values={rule.roles}
            collapsed
            onChange={(roles) => {
              onChange({ ...rule, roles });
            }}
          />
          <CheckList
            legend="Plans (any of)"
            path={`${path}.planIds`}
            errors={errors}
            options={planOptions}
            values={rule.planIds}
            collapsed
            onChange={(planIds) => {
              onChange({ ...rule, planIds });
            }}
          />
        </>
      )}
      <div className="grid gap-1">
        <label className="type-caption text-foreground-muted" htmlFor={`${path}-countries`}>
          Countries (ISO codes, any of)
        </label>
        <input
          id={`${path}-countries`}
          type="text"
          value={countries}
          placeholder="GB, IE"
          aria-invalid={countryError === undefined ? undefined : true}
          className="w-full rounded-card border border-border bg-surface px-2 py-1.5 font-mono text-sm"
          onChange={(event) => {
            setCountries(event.target.value);
            onChange({ ...rule, countries: parseCodeList(event.target.value) });
          }}
        />
        {countryError === undefined ? null : (
          <span className="text-sm text-danger">{countryError.message}</span>
        )}
      </div>
      <CheckList
        legend="Flags (all must be on)"
        path={`${path}.flags`}
        errors={errors}
        options={FLAG_OPTIONS}
        values={rule.flags}
        collapsed
        onChange={(flags) => {
          onChange({ ...rule, flags });
        }}
      />
      <CheckList
        legend="Platforms"
        path={`${path}.platforms`}
        errors={errors}
        options={FLAG_PLATFORMS.map((value) => ({ value, label: value }))}
        values={rule.platforms}
        onChange={(platforms) => {
          onChange({ ...rule, platforms });
        }}
      />
      {cmsErrorAt(errors, path) === undefined ? null : (
        <p className="text-sm text-danger">{cmsErrorAt(errors, path)}</p>
      )}
    </fieldset>
  );
}
