/**
 * Turning the listing editor's `FormData` into the shapes the API accepts.
 *
 * Pure, so it is testable with no request and no network — which matters,
 * because most of what can go wrong in a form this size is here rather than in
 * the fetch: an empty text input is `''` and not `undefined`, a number input is
 * a string, a latitude and a longitude are two fields and one object, and a
 * textarea of specialties is one string that means a list.
 *
 * ## Empty means "clear it", absent means "leave it"
 *
 * The distinction the API's `PATCH` is built on — `BusinessWriteSchema` marks
 * every field `nullish()` and omits what was not sent. A form that turned an
 * untouched field into `null` would erase a description every time somebody
 * changed a phone number, and one that turned a cleared field into `undefined`
 * would make "remove my website" impossible.
 *
 * So: a field the form did not carry is omitted; a field carrying an empty
 * string becomes `null`. `hasField` is what tells the two apart, and it is the
 * reason these helpers take the whole `FormData` rather than pre-read strings.
 */

import { z } from 'zod';

/** What `PATCH /businesses/:id` accepts — no `name`; see `listing.actions.ts`. */
export const ListingPatchSchema = z
  .object({
    description: z.string().max(20_000).nullish(),
    specialties: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    history: z.string().max(20_000).nullish(),
    meetTheOwner: z
      .object({
        name: z.string().trim().min(1).max(120),
        role: z.string().trim().min(1).max(120).nullish(),
        bio: z.string().trim().min(1).max(2_000).nullish(),
      })
      .nullish(),
    address: z
      .object({
        line1: z.string().trim().min(1).max(200),
        line2: z.string().trim().min(1).max(200).nullish(),
        locality: z.string().trim().min(1).max(120).nullish(),
        region: z.string().trim().min(1).max(120).nullish(),
        postalCode: z.string().trim().min(1).max(24).nullish(),
        country: z.string().trim().length(2).toUpperCase(),
      })
      .nullish(),
    coordinates: z
      .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
      .nullish(),
    phone: z.string().trim().max(32).nullish(),
    website: z.union([z.url(), z.literal(null)]).optional(),
    email: z.union([z.email(), z.literal(null)]).optional(),
    priceLevel: z
      .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.null()])
      .optional(),
    yearsInBusiness: z.union([z.int().min(0).max(500), z.null()]).optional(),
  })
  .strict();
export type ListingPatch = z.infer<typeof ListingPatchSchema>;

export function parseListingForm(form: FormData): Record<string, unknown> {
  const patch: Record<string, unknown> = {};

  assign(patch, form, 'description', (value) => textOrNull(value));
  assign(patch, form, 'history', (value) => textOrNull(value));
  assign(patch, form, 'phone', (value) => textOrNull(value));
  assign(patch, form, 'website', (value) => textOrNull(value));
  assign(patch, form, 'email', (value) => textOrNull(value));

  if (hasField(form, 'specialties')) {
    // One textarea, one phrase per line. Blank lines are not phrases.
    patch['specialties'] = String(form.get('specialties') ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  if (hasField(form, 'priceLevel')) {
    const raw = String(form.get('priceLevel') ?? '').trim();
    patch['priceLevel'] = raw.length === 0 ? null : Number(raw);
  }

  if (hasField(form, 'yearsInBusiness')) {
    const raw = String(form.get('yearsInBusiness') ?? '').trim();
    patch['yearsInBusiness'] = raw.length === 0 ? null : Number(raw);
  }

  if (hasField(form, 'ownerName')) {
    const name = String(form.get('ownerName') ?? '').trim();
    /*
     * The block is one fact: a name with no name is not a "meet the owner"
     * section with an empty heading, it is the absence of one. Clearing the
     * name therefore clears the block, which is what somebody emptying the
     * field means.
     */
    patch['meetTheOwner'] =
      name.length === 0
        ? null
        : {
            name,
            role: textOrNull(String(form.get('ownerRole') ?? '')),
            bio: textOrNull(String(form.get('ownerBio') ?? '')),
          };
  }

  if (hasField(form, 'line1')) {
    const line1 = String(form.get('line1') ?? '').trim();
    const country = String(form.get('country') ?? '').trim();
    // Same argument as the owner block: a street line and a country are what
    // make an address an address, and without them there is nothing to store.
    patch['address'] =
      line1.length === 0 || country.length === 0
        ? null
        : {
            line1,
            line2: textOrNull(String(form.get('line2') ?? '')),
            locality: textOrNull(String(form.get('locality') ?? '')),
            region: textOrNull(String(form.get('region') ?? '')),
            postalCode: textOrNull(String(form.get('postalCode') ?? '')),
            country,
          };
  }

  if (hasField(form, 'latitude') || hasField(form, 'longitude')) {
    const latitude = numberOrNull(String(form.get('latitude') ?? ''));
    const longitude = numberOrNull(String(form.get('longitude') ?? ''));
    /*
     * Both or neither. Half a pin is not a location, and `(0, 0)` is the value
     * `validateBusinessCoordinates` refuses precisely because it is what a form
     * submits when the map never loaded — a shop in the Gulf of Guinea, and in
     * every "near me" search run from a browser with no location.
     *
     * `numberOrNull` rather than `Number`, because **`Number('') === 0`**: a
     * latitude typed with the longitude left blank came out as `(51.5, 0)`,
     * which is finite, plausible and wrong. Found by `test/unit/forms.test.ts`.
     */
    patch['coordinates'] = latitude === null || longitude === null ? null : { latitude, longitude };
  }

  return patch;
}

/* ------------------------------------------------------------ service area */

/**
 * Exactly one of a named place or a radius around the pin.
 *
 * The API's `ServiceAreaInputSchema` also accepts an uploaded GeoJSON boundary;
 * this form does not offer one, because drawing a polygon needs a map editor
 * and the platform-side console already has the upload for the rare case. The
 * refinement here mirrors the API's so the refusal is the same either way.
 */
export const ServiceAreaFormSchema = z
  .object({
    label: z.string().trim().min(1).max(120).nullish(),
    locationId: z.uuid().nullish(),
    center: z
      .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
      .nullish(),
    radiusM: z.int().positive().max(20_000_000).nullish(),
  })
  .strict()
  .refine(
    (value) =>
      [value.locationId != null, value.center != null && value.radiusM != null].filter(Boolean)
        .length === 1,
    {
      message: 'Pick a place, or a distance around your pin — not both.',
      path: ['locationId'],
    },
  );
export type ServiceAreaForm = z.infer<typeof ServiceAreaFormSchema>;

export function parseServiceAreaForm(form: FormData): Record<string, unknown> {
  const shape = String(form.get('shape') ?? '');
  const label = textOrNull(String(form.get('label') ?? ''));

  if (shape === 'location') {
    return { label, locationId: textOrNull(String(form.get('locationId') ?? '')) };
  }

  // Same trap as the pin above: `Number('') === 0`, so a radius with no centre
  // would have come out as a circle around Null Island rather than as the
  // incomplete form it is.
  const latitude = numberOrNull(String(form.get('centerLatitude') ?? ''));
  const longitude = numberOrNull(String(form.get('centerLongitude') ?? ''));
  const radiusKm = numberOrNull(String(form.get('radiusKm') ?? ''));

  return {
    label,
    center: latitude === null || longitude === null ? null : { latitude, longitude },
    // Kilometres in the form because that is what people type; metres on the
    // wire because that is what PostGIS measures in.
    radiusM: radiusKm === null || radiusKm <= 0 ? null : Math.round(radiusKm * 1_000),
  };
}

/* ------------------------------------------------------------------ helpers */

/**
 * Was this field on the form at all?
 *
 * The difference between "clear it" and "leave it alone" — see the header. A
 * `FormData` that never carried the key means the section was not rendered,
 * which is what a per-section save looks like.
 */
export function hasField(form: FormData, name: string): boolean {
  return form.has(name);
}

/**
 * A number, or `null` for anything that is not one — **including an empty
 * string**.
 *
 * `Number('')` is `0`, which is the trap this exists for: a coordinate field
 * left blank becomes a perfectly finite zero, and a half-filled pin becomes a
 * real place off the coast of Africa. Every numeric field read from a form in
 * this module goes through here.
 */
export function numberOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `''` → `null`, anything else trimmed. */
export function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function assign(
  patch: Record<string, unknown>,
  form: FormData,
  name: string,
  read: (value: string) => unknown,
): void {
  if (!hasField(form, name)) return;
  patch[name] = read(String(form.get(name) ?? ''));
}
