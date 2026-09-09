/**
 * Answers to catalogue fields — the dating extension (`PROF-2`, `PROF-3`).
 *
 * P16 built the catalogue and `profile-values.ts` decides whether a value fits
 * one. This is what stands between them and the table: it resolves the field by
 * key, gathers the three things the pure validator cannot know for itself, and
 * writes the row.
 *
 * ## The three things it gathers
 *
 * 1. **The catalogue's option keys**, when a field's options come from
 *    `catalog_items` — read through `CatalogService`, the interface
 *    `modules/taxonomy` exports. Nine of the twenty-three fields are backed
 *    this way.
 * 2. **The account's own media ids**, for a `photo_prompt_answers` value — read
 *    through `MEDIA_LOOKUP`, the port `modules/content` exports. Without it an
 *    id copied from somebody else's gallery would render on this profile.
 * 3. **The configured text and number bounds**, because CLAUDE.md puts product
 *    rules in the `config` table and a ceiling written into the validator would
 *    be the one nobody could change.
 *
 * ## Requiredness binds while Date Mode is on, and only as a refusal to clear
 *
 * Every catalogue field *is* the dating extension (`PROF-2`), so a `required`
 * field — the catalogue's `birthdate`, or Opening Moves in `CA` — is required
 * of somebody using Date Mode and of nobody else. It is enforced here as
 * **"you may not delete this while Date Mode is on"**, and reported as
 * `missingRequired` by the completion engine.
 *
 * It cannot be enforced on write, and that is the whole design: an empty
 * profile has no required answers, so a validator that demanded them would
 * refuse the first edit of every new account and leave the profile unfillable.
 * The two halves together give the property the requirement actually wants —
 * a Date Mode profile that has answered cannot un-answer, and one that has not
 * is told what is missing.
 *
 * ## Sensitive fields
 *
 * `ethnicity`, `orientation`, `religion` and `political_views` need nothing
 * special here, which is the point of deriving them in the catalogue: their
 * `visibilityDefault` is already `hidden`, so a first write stores the answer
 * and shows it to nobody, and the region rules that gate them are the same
 * rules `validateProfileFieldValue` applies to every field.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  isSensitiveProfileField,
  validateProfileFieldValue,
  type FieldError,
  type ProfileFieldOptions,
  type ProfileFieldValueWrite,
  type ProfileFieldVisibility,
} from '@jeiger/contracts';

import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CatalogService } from '../../taxonomy/catalogs/catalog.service.js';
import type { ProfileFieldValueRow } from '../entities/profile-field-value.entity.js';
import { ProfileStore } from '../profile.store.js';
import { ProfileFieldNotFoundError, ProfileFieldService } from './profile-field.service.js';

/** A value was refused. Carries the per-field errors a form binds to. */
export class ProfileValueRejectedError extends Error {
  constructor(readonly errors: readonly FieldError[]) {
    super(errors[0]?.message ?? 'That answer was refused.');
    this.name = 'ProfileValueRejectedError';
  }
}

/** A required field cannot be cleared while Date Mode is on. */
export class RequiredFieldError extends Error {
  constructor(readonly fieldKey: string) {
    super(
      `"${fieldKey}" is required while Date Mode is on. Turn Date Mode off, or answer it differently.`,
    );
    this.name = 'RequiredFieldError';
  }
}

/** Who is writing, and where from. */
export interface ProfileValueActor {
  readonly userId: string;
  /** ISO-3166-1 alpha-2 from `request.geo`, never from a parameter. */
  readonly country?: string | undefined;
  /** `profiles.dating_enabled`. Decides whether requiredness binds. */
  readonly datingEnabled: boolean;
}

@Injectable()
export class ProfileValueService {
  constructor(
    private readonly fields: ProfileFieldService,
    private readonly catalogs: CatalogService,
    private readonly store: ProfileStore,
    private readonly config: ConfigStore,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
  ) {}

  /**
   * Write one answer.
   *
   * The visibility rule on a first write is the field's catalogued
   * `visibilityDefault`; on a later one it is whatever is already stored unless
   * the caller names a new value. So re-answering ethnicity does not silently
   * re-publish it, and answering it for the first time does not publish it at
   * all.
   */
  async put(
    actor: ProfileValueActor,
    fieldKey: string,
    input: ProfileFieldValueWrite,
  ): Promise<ProfileFieldValueRow> {
    const field = await this.fields.byKey(fieldKey);
    const numbers = await this.config.get('profile.field_number_range');

    const result = validateProfileFieldValue(field, input.value, {
      country: actor.country,
      catalogKeys: await this.catalogKeysFor(field.options),
      // Asked only for the one type that can carry a media id: every other
      // field would pay for a query whose answer it cannot use.
      ...(field.type === 'photo_prompt_answers'
        ? { ownedMediaIds: await this.media.profileMediaIds(actor.userId) }
        : {}),
      textMaxLength: await this.config.get('profile.field_text_max_length', this.scope(actor)),
      numberMin: numbers.min,
      numberMax: numbers.max,
    });

    if (!result.ok) throw new ProfileValueRejectedError(result.errors);

    const existing = await this.store
      .values(actor.userId)
      .then((rows) => rows.find((row) => row.fieldId === field.id));

    const visibility: ProfileFieldVisibility =
      input.visibility ?? existing?.visibility ?? field.visibilityDefault;

    return this.store.putValue({
      userId: actor.userId,
      fieldId: field.id,
      value: result.value,
      visibility,
    });
  }

  /**
   * Change who may see an answer without touching the answer (`PROF-5`).
   *
   * A separate route from `put` because feature map §2's ethnicity row is
   * "(show/hide)" — a control beside the value, not a re-submission of it — and
   * because making a client resend an answer to hide it is how an answer gets
   * accidentally changed.
   */
  async setVisibility(
    actor: ProfileValueActor,
    fieldKey: string,
    visibility: ProfileFieldVisibility,
  ): Promise<ProfileFieldValueRow> {
    const field = await this.fields.byKey(fieldKey);

    const changed = await this.store.setVisibility(actor.userId, field.id, visibility);
    if (!changed) throw new ProfileFieldNotFoundError(fieldKey);

    const row = await this.store
      .values(actor.userId)
      .then((rows) => rows.find((entry) => entry.fieldId === field.id));
    if (row === undefined) throw new ProfileFieldNotFoundError(fieldKey);
    return row;
  }

  /**
   * Remove an answer.
   *
   * The one place requiredness is enforced. `resolveProfileFieldForCountry` is
   * asked rather than `field.required` alone, so the Opening Moves rule —
   * required in `CA` and optional everywhere else — is the same rule the form
   * and the completion engine read.
   */
  async remove(actor: ProfileValueActor, fieldKey: string): Promise<boolean> {
    const field = await this.fields.byKey(fieldKey);

    if (actor.datingEnabled) {
      const offered = await this.fields.forCountry(actor.country);
      const resolved = offered.find((entry) => entry.key === fieldKey);
      if (resolved?.required === true) throw new RequiredFieldError(fieldKey);
    }

    return this.store.deleteValue(actor.userId, field.id);
  }

  /** Whether a field key is one of the four sensitive ones — for the wire shape. */
  isSensitive(fieldKey: string): boolean {
    return isSensitiveProfileField(fieldKey);
  }

  /**
   * The legal option keys for a catalogue-backed field, or `undefined`.
   *
   * `undefined` for `inline` and `none`, because the validator reads the
   * inline options off the field itself and checks nothing for a field whose
   * choices are not a list JEIGER holds.
   */
  private async catalogKeysFor(options: ProfileFieldOptions): Promise<string[] | undefined> {
    if (options.source !== 'catalog') return undefined;
    const items = await this.catalogs.items(options.catalog);
    return items.map((item) => item.key);
  }

  private scope(actor: ProfileValueActor): { region?: string } {
    return actor.country === undefined ? {} : { region: actor.country };
  }
}
