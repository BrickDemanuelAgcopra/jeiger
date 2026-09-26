/**
 * The campaign wizard's and the promotion checkout's `FormData`, read into the
 * contracts write bodies (P93a · `ADS-1`, `ADS-2`).
 *
 * ## Parsed with the API's own schema
 *
 * `AdCampaignWriteSchema` and `AdPromotionPurchaseSchema` are what the
 * controller parses with, so a refusal found here carries the **same field
 * paths** the API's would (`creative.headline`, `monthlyBudgetMinor`) and the
 * form binds either to the same control. The cross-field rules — a placement
 * that cannot draw the subject, a window that ends before it starts, a monthly
 * budget below the daily one — are the schema's refinements, not a second copy.
 *
 * ## One control name per field, and nothing typed is lost
 *
 * The names below are the only spelling of each field; the form component
 * imports them rather than retyping strings. A dimension the wizard does not
 * draw (a campaign's `categoryIds` and `interests`, written by an earlier
 * client or none) is carried through as hidden inputs, so saving the budget of
 * a campaign never silently drops its targeting.
 *
 * ## Money
 *
 * Typed in major units and converted with `toMinorUnits`, the conversion every
 * other money field in this app uses. An empty optional amount is `null` —
 * "no monthly cap" — never zero.
 */

import {
  AdCampaignWriteSchema,
  AdPromotionPurchaseSchema,
  type AdCampaignWrite,
  type AdPromotionPurchase,
  type AdSubject,
  type AdSubjectType,
} from '@jeiger/contracts';

import { fromZod, type ActionFailure } from '@/actions/action-result';
import { instantFromLocal } from '@/lib/business-page-form';
import { toMinorUnits } from '@/lib/product-form';

export const CAMPAIGN_FIELDS = {
  name: 'name',
  objective: 'objective',
  subject: 'subject',
  placements: 'placements',
  countries: 'countries',
  keywords: 'keywords',
  locationIds: 'locationIds',
  categoryIds: 'categoryIds',
  interests: 'interests',
  platforms: 'platforms',
  bidModel: 'bidModel',
  bid: 'bid',
  dailyBudget: 'dailyBudget',
  monthlyBudget: 'monthlyBudget',
  pacing: 'pacing',
  impressionsPerDay: 'impressionsPerDay',
  clicksPerDay: 'clicksPerDay',
  startsAt: 'startsAt',
  endsAt: 'endsAt',
  headline: 'headline',
  body: 'body',
  imageMediaId: 'imageMediaId',
  cta: 'cta',
  packageId: 'packageId',
} as const;

/**
 * The API's field path → the control that shows its message.
 *
 * A refusal about `bidMinor` is drawn under the **Bid** box, which the person
 * filled in major units; the path is the API's and the control is the form's.
 */
export const FIELD_OF_PATH: Readonly<Record<string, string>> = {
  bidMinor: CAMPAIGN_FIELDS.bid,
  dailyBudgetMinor: CAMPAIGN_FIELDS.dailyBudget,
  monthlyBudgetMinor: CAMPAIGN_FIELDS.monthlyBudget,
  'creative.headline': CAMPAIGN_FIELDS.headline,
  'creative.body': CAMPAIGN_FIELDS.body,
  'creative.imageMediaId': CAMPAIGN_FIELDS.imageMediaId,
  'creative.cta': CAMPAIGN_FIELDS.cta,
  'limits.impressionsPerDay': CAMPAIGN_FIELDS.impressionsPerDay,
  'limits.clicksPerDay': CAMPAIGN_FIELDS.clicksPerDay,
  'targeting.countries': CAMPAIGN_FIELDS.countries,
  'targeting.keywords': CAMPAIGN_FIELDS.keywords,
  subject: CAMPAIGN_FIELDS.subject,
  'subject.id': CAMPAIGN_FIELDS.subject,
  'subject.type': CAMPAIGN_FIELDS.subject,
};

/** The control a field error belongs to — its own name when it has no mapping. */
export function controlOf(path: string): string {
  if (FIELD_OF_PATH[path] !== undefined) return FIELD_OF_PATH[path];
  // `placements.0`, `targeting.countries.3`: the list, not the item.
  const [head, second] = path.split('.');
  if (head === 'targeting' && second !== undefined) return second;
  return head ?? path;
}

export type Parsed<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly failure: ActionFailure };

/** `business:<id>` — the one value a subject `<select>` option carries. */
export function subjectValue(subject: AdSubject): string {
  return `${subject.type}:${subject.id}`;
}

export function subjectOf(value: string): { type: AdSubjectType | string; id: string } | null {
  const at = value.indexOf(':');
  if (at <= 0) return null;
  return { type: value.slice(0, at), id: value.slice(at + 1) };
}

/** `"gb, FR ,, us"` → `['GB', 'FR', 'US']`, deduplicated. */
export function splitCountries(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\s,]+/u)
        .map((part) => part.trim().toUpperCase())
        .filter((part) => part.length > 0),
    ),
  ];
}

/** One phrase per line or comma — a keyword may contain a space ("vegan brunch"). */
export function splitKeywords(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\n,]+/u)
        .map((part) => part.trim())
        .filter((part) => part.length > 0),
    ),
  ];
}

function text(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

function all(form: FormData, name: string): string[] {
  return form
    .getAll(name)
    .map((value) => String(value).trim())
    .filter((value) => value.length > 0);
}

/** A positive integer, `null` for an empty box, the raw text otherwise (so the schema reports it). */
function count(form: FormData, name: string): number | null | string {
  const raw = text(form, name);
  if (raw.length === 0) return null;
  const value = Number(raw);
  return Number.isInteger(value) ? value : raw;
}

/** An amount in minor units, `null` when empty, the raw text when unreadable. */
function money(form: FormData, name: string): number | null | string {
  const raw = text(form, name);
  if (raw.length === 0) return null;
  return toMinorUnits(raw) ?? raw;
}

/**
 * A `datetime-local` value as an ISO instant in the listing's zone; absent,
 * `null`; unreadable, the raw text so the schema says so.
 */
function instant(form: FormData, name: string, timezone: string | null): string | null {
  const raw = text(form, name);
  const parsed = instantFromLocal(raw, timezone);
  if (parsed === undefined) return raw;
  return parsed === null ? null : parsed.toISOString();
}

function creativeOf(form: FormData): Record<string, unknown> {
  const body = text(form, CAMPAIGN_FIELDS.body);
  const image = text(form, CAMPAIGN_FIELDS.imageMediaId);
  return {
    headline: text(form, CAMPAIGN_FIELDS.headline),
    body: body.length === 0 ? null : body,
    imageMediaId: image.length === 0 ? null : image,
    cta: text(form, CAMPAIGN_FIELDS.cta),
  };
}

export function parseCampaignForm(
  form: FormData,
  timezone: string | null,
): Parsed<AdCampaignWrite> {
  const subject = subjectOf(text(form, CAMPAIGN_FIELDS.subject));
  const monthly = money(form, CAMPAIGN_FIELDS.monthlyBudget);

  const candidate = {
    name: text(form, CAMPAIGN_FIELDS.name),
    objective: text(form, CAMPAIGN_FIELDS.objective),
    subject: subject ?? { type: '', id: '' },
    placements: all(form, CAMPAIGN_FIELDS.placements),
    targeting: {
      countries: splitCountries(text(form, CAMPAIGN_FIELDS.countries)),
      keywords: splitKeywords(String(form.get(CAMPAIGN_FIELDS.keywords) ?? '')),
      locationIds: all(form, CAMPAIGN_FIELDS.locationIds),
      categoryIds: all(form, CAMPAIGN_FIELDS.categoryIds),
      interests: all(form, CAMPAIGN_FIELDS.interests),
      platforms: all(form, CAMPAIGN_FIELDS.platforms),
    },
    bidModel: text(form, CAMPAIGN_FIELDS.bidModel),
    bidMinor: money(form, CAMPAIGN_FIELDS.bid),
    dailyBudgetMinor: money(form, CAMPAIGN_FIELDS.dailyBudget),
    ...(monthly === null ? {} : { monthlyBudgetMinor: monthly }),
    pacing: text(form, CAMPAIGN_FIELDS.pacing) || 'asap',
    limits: {
      impressionsPerDay: count(form, CAMPAIGN_FIELDS.impressionsPerDay),
      clicksPerDay: count(form, CAMPAIGN_FIELDS.clicksPerDay),
    },
    startsAt: instant(form, CAMPAIGN_FIELDS.startsAt, timezone),
    endsAt: instant(form, CAMPAIGN_FIELDS.endsAt, timezone),
    creative: creativeOf(form),
  };

  const parsed = AdCampaignWriteSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, failure: fromZod(parsed.error, 'Check the campaign.') };
  return { ok: true, data: parsed.data };
}

/**
 * The promotion checkout's body.
 *
 * An untouched audience sends **no** `targeting` at all: an empty list and an
 * absent key mean the same thing to the engine, and sending empties would
 * record a choice nobody made (the boost panel's rule, P87e).
 */
export function parsePromotionForm(form: FormData): Parsed<AdPromotionPurchase> {
  const subject = subjectOf(text(form, CAMPAIGN_FIELDS.subject));
  const countries = splitCountries(text(form, CAMPAIGN_FIELDS.countries));
  const locationIds = all(form, CAMPAIGN_FIELDS.locationIds);
  const platforms = all(form, CAMPAIGN_FIELDS.platforms);
  const targeting = {
    ...(countries.length === 0 ? {} : { countries }),
    ...(locationIds.length === 0 ? {} : { locationIds }),
    ...(platforms.length === 0 ? {} : { platforms }),
  };

  const parsed = AdPromotionPurchaseSchema.safeParse({
    packageId: text(form, CAMPAIGN_FIELDS.packageId),
    subject: subject ?? { type: '', id: '' },
    creative: creativeOf(form),
    ...(Object.keys(targeting).length === 0 ? {} : { targeting }),
  });
  if (!parsed.success) return { ok: false, failure: fromZod(parsed.error, 'Check the promotion.') };
  return { ok: true, data: parsed.data };
}
