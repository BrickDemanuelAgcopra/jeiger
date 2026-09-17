/**
 * Feature map §15's filters, read and written (P65 · `DATE-2`; ADR-073 §5).
 *
 * ## The tier is data
 *
 * Which fields are advanced filters is the profile catalogue's `premium`
 * flag (`PREMIUM_FILTER_FIELD_KEYS` seeds the nine §15 names; an
 * administrator can move one). `ethnicity` is its own tier with its own key.
 * Nothing else in the catalogue is a filter: a select field an administrator
 * has not marked premium is displayed on a profile, not searched on.
 *
 * ## Two routes, two gates
 *
 * The basic filters are a self-service preference — no plan may withhold a
 * distance — so `saveBasic` is reached through a waived route. The advanced
 * ones sit behind `@Requires('filters.advanced')` on their route, which is
 * where a Free account meets the 403; and `ethnicity` inside that body is
 * asked again here through `can('filters.ethnicity')`, because that key is
 * the one `eligibility_rules` confines to a market (ADR-073 §7). A refusal
 * carries the pipeline's reason, the `EventCapabilities` shape.
 *
 * ## Inputs a rule does not take are refused, not ignored
 *
 * An unknown field, a non-filter field, a wrong shape for the field's type,
 * an option the field does not offer — each is a `{field, code, message}`
 * error in a 400 (P45's rule). Saving a filter that matched nothing would be
 * a silently empty feed.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  DatingAdvancedFiltersSchema,
  DatingBasicFiltersSchema,
  type DatingAdvancedFilters,
  type DatingBasicFilters,
  type DatingFilterAccess,
  type DatingFilterField,
  type DatingFiltersView,
  type Decision,
  type FeatureKey,
} from '@jeiger/contracts';

import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import {
  ProfileFieldService,
  type ProfileFieldForCountry,
} from '../../profile/fields/profile-field.service.js';
import { DatingRejectedError, invalidFilters, type DatingFieldError } from '../dating-errors.js';
import { DatingEvents } from '../dating.events.js';
import type { DatingActor } from '../dating.types.js';
import { DatingPreferencesStore } from './dating-preferences.store.js';

const ETHNICITY_KEY = 'ethnicity';
const LANGUAGES_KEY = 'languages';

@Injectable()
export class DatingFiltersService {
  constructor(
    private readonly store: DatingPreferencesStore,
    private readonly fields: ProfileFieldService,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    private readonly resolver: EntitlementResolver,
    private readonly events: DatingEvents,
  ) {}

  async view(actor: DatingActor): Promise<DatingFiltersView> {
    const [preferences, viewer, fields, advanced, ethnicity] = await Promise.all([
      this.store.find(actor.userId),
      this.profiles.viewerFactsOf(actor.userId),
      this.filterFields(actor),
      this.decide(actor, 'filters.advanced'),
      this.decide(actor, 'filters.ethnicity'),
    ]);
    return {
      basic: preferences.basic,
      advanced: preferences.advanced,
      seeking: [...(viewer?.seeking ?? [])],
      fields,
      access: { advanced: accessOf(advanced), ethnicity: accessOf(ethnicity) },
    };
  }

  async saveBasic(actor: DatingActor, input: unknown): Promise<DatingFiltersView> {
    const parsed = DatingBasicFiltersSchema.safeParse(input);
    if (!parsed.success) throw invalidFilters(zodErrors(parsed.error.issues));
    const basic: DatingBasicFilters = parsed.data;

    if (basic.languages.length > 0) {
      const catalogue = await this.fields.forCountry(actor.entitlement.country);
      const languages = catalogue.find((field) => field.key === LANGUAGES_KEY);
      const errors = optionErrors(LANGUAGES_KEY, languages, basic.languages);
      if (errors.length > 0) throw invalidFilters(errors);
    }

    await this.store.saveBasic(actor.userId, basic);
    await this.events.preferencesUpdated(actor.userId);
    return this.view(actor);
  }

  async saveAdvanced(actor: DatingActor, input: unknown): Promise<DatingFiltersView> {
    const parsed = DatingAdvancedFiltersSchema.safeParse(input);
    if (!parsed.success) throw invalidFilters(zodErrors(parsed.error.issues));
    const requested: DatingAdvancedFilters = parsed.data;

    const catalogue = await this.fields.forCountry(actor.entitlement.country);
    const byKey = new Map(catalogue.map((field) => [field.key, field]));

    // The one filter with its own key is asked first, so a refusal names the
    // capability rather than a field error naming the shape.
    if (ETHNICITY_KEY in requested && byKey.get(ETHNICITY_KEY) !== undefined) {
      const decision = await this.decide(actor, 'filters.ethnicity');
      if (!decision.allowed) throw refusal('filters.ethnicity', decision);
    }

    const errors: DatingFieldError[] = [];
    for (const [key, value] of Object.entries(requested)) {
      const field = byKey.get(key);
      if (field === undefined || tierOf(field) === undefined) {
        errors.push({ field: key, code: 'not_a_filter', message: 'That is not a filter.' });
        continue;
      }
      errors.push(...shapeErrors(field, value));
    }
    if (errors.length > 0) throw invalidFilters(errors);

    await this.store.saveAdvanced(actor.userId, requested);
    await this.events.preferencesUpdated(actor.userId);
    return this.view(actor);
  }

  /** The advanced and ethnicity filters the settings screen offers, for this country. */
  private async filterFields(actor: DatingActor): Promise<DatingFilterField[]> {
    const catalogue = await this.fields.forCountry(actor.entitlement.country);
    return catalogue.flatMap((field) => {
      const tier = tierOf(field);
      if (tier === undefined) return [];
      const type = field.type;
      if (type !== 'single_select' && type !== 'multi_select' && type !== 'number') return [];
      return [
        {
          key: field.key,
          label: field.label,
          type,
          tier,
          unit: field.unit,
          options:
            field.options.source === 'inline'
              ? field.options.options.map((option) => ({ key: option.key, label: option.label }))
              : null,
        },
      ];
    });
  }

  private async decide(actor: DatingActor, featureKey: FeatureKey): Promise<Decision> {
    return this.resolver.can(actor.entitlement, featureKey, { consume: false });
  }
}

/* ------------------------------------------------------------------ pure */

/** `advanced` for a premium field, `ethnicity` for its own, `undefined` for a non-filter. */
export function tierOf(
  field: Pick<ProfileFieldForCountry, 'key' | 'premium' | 'filterable' | 'status'>,
): 'advanced' | 'ethnicity' | undefined {
  if (!field.filterable || field.status !== 'active') return undefined;
  if (field.key === ETHNICITY_KEY) return 'ethnicity';
  return field.premium ? 'advanced' : undefined;
}

/** The value's shape must be the field's, and its keys the field's options. */
export function shapeErrors(
  field: ProfileFieldForCountry,
  value: DatingAdvancedFilters[string],
): DatingFieldError[] {
  if (field.type === 'number') {
    return Array.isArray(value)
      ? [{ field: field.key, code: 'range_expected', message: 'Give a min and/or max.' }]
      : [];
  }
  if (field.type === 'single_select' || field.type === 'multi_select') {
    if (!Array.isArray(value)) {
      return [
        { field: field.key, code: 'options_expected', message: 'Choose one or more options.' },
      ];
    }
    return optionErrors(field.key, field, value);
  }
  return [{ field: field.key, code: 'not_a_filter', message: 'That is not a filter.' }];
}

function optionErrors(
  key: string,
  field: ProfileFieldForCountry | undefined,
  chosen: readonly string[],
): DatingFieldError[] {
  if (field === undefined) {
    return [{ field: key, code: 'not_a_filter', message: 'That is not a filter.' }];
  }
  if (field.options.source !== 'inline') {
    // A catalogue-backed list is validated by the module that serves it; none
    // of the filter fields is one, and a filter this cannot check is refused.
    return [{ field: key, code: 'not_a_filter', message: 'That is not a filter.' }];
  }
  const allowed = new Set(field.options.options.map((option) => option.key));
  const unknown = chosen.filter((option) => !allowed.has(option));
  return unknown.length === 0
    ? []
    : [
        {
          field: key,
          code: 'unknown_option',
          message: `Not an option: ${unknown.join(', ')}.`,
        },
      ];
}

function zodErrors(
  issues: readonly { path: PropertyKey[]; message: string }[],
): DatingFieldError[] {
  return issues.map((issue) => ({
    field: issue.path.map(String).join('.'),
    code: 'invalid',
    message: issue.message,
  }));
}

function accessOf(decision: Decision): DatingFilterAccess {
  if (decision.allowed) return { allowed: true };
  return {
    allowed: false,
    reason: decision.reason,
    ...(decision.upgradePath === undefined ? {} : { upgradePath: decision.upgradePath }),
  };
}

function refusal(featureKey: FeatureKey, decision: Decision): DatingRejectedError {
  const denied = decision.allowed ? undefined : decision;
  return new DatingRejectedError('capability', 'You do not have access to this capability.', {
    featureKey,
    reason: denied?.reason,
    ...(denied?.upgradePath === undefined ? {} : { upgradePath: denied.upgradePath }),
    ...(denied?.resetsAt === undefined ? {} : { resetsAt: denied.resetsAt }),
  });
}
