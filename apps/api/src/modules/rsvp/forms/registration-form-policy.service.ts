/**
 * The registration form builder's rules, resolved for one caller (P100d ·
 * `NET-1`, `RSVP-1`; feature map §27 row 3; ADR-139).
 *
 * The rules themselves are pure contracts functions (`validateRegistrationForm`,
 * `checkRegistrationAnswers`); this service only gathers their inputs, so the
 * settings write, the RSVP and the settings read all ask the same question the
 * same way:
 *
 * | input | from |
 * |---|---|
 * | max questions, label length, answer length | `rsvp.max_questions`, `rsvp.question_max_length`, `rsvp.answer_max_length` (P48's) |
 * | the enabled types | `rsvp.form_field_types` (region) |
 * | the sensitive list | `rsvp.form_sensitive_fields` (region) |
 * | the dating categories' regions | `SENSITIVE_FIELD_REGIONS` — the profile catalogue's own rule |
 * | the builder | the `registration_form_builder` flag (no `gates`, so asked here) |
 *
 * **Every unknown fails closed.** An unreadable flag is a builder that is off;
 * a profile lookup that throws refuses all four dating categories — the
 * `resolveProfileFieldForCountry` posture, because an answer collected where it
 * may not be cannot be uncollected.
 *
 * **Whose region.** The organizer's when they build the form (that is where the
 * form is being written); the respondent's when they answer it — a category the
 * respondent's region refuses is a question they are **not asked**
 * (`restrictedQuestionIds`), and an answer to it is refused.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  SENSITIVE_PROFILE_FIELD_KEYS,
  type AnswerRules,
  type FormField,
  type FormRules,
  type SensitiveFieldRule,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  SENSITIVE_FIELD_REGIONS,
  type SensitiveFieldRegionLookup,
} from '../../profile/directory/sensitive-field-regions.port.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';

@Injectable()
export class RegistrationFormPolicy {
  private readonly logger = new Logger(RegistrationFormPolicy.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(SENSITIVE_FIELD_REGIONS) private readonly regions: SensitiveFieldRegionLookup,
  ) {}

  /** What the builder is held to when this organizer saves a form. */
  async formRules(actor: RsvpActor): Promise<FormRules> {
    const context = configContextOf(actor);
    const [maxFields, labelMaxLength, fieldTypes, sensitive, regionRefused, builder] =
      await Promise.all([
        this.config.get('rsvp.max_questions', context),
        this.config.get('rsvp.question_max_length', context),
        this.config.get('rsvp.form_field_types', context),
        this.config.get('rsvp.form_sensitive_fields', context),
        this.regionRefused(actor.entitlement.country),
        this.builderOn(actor),
      ]);
    return { maxFields, labelMaxLength, fieldTypes, sensitive, regionRefused, builder };
  }

  /** What one respondent's answers are checked against. */
  async answerRules(actor: RsvpActor, fields: readonly FormField[]): Promise<AnswerRules> {
    const [answerMaxLength, restricted] = await Promise.all([
      this.config.get('rsvp.answer_max_length', configContextOf(actor)),
      this.restrictedFor(actor.entitlement.country, fields),
    ]);
    return { answerMaxLength, restricted };
  }

  /**
   * The questions somebody in this country is not asked: a sensitive category
   * the region's list refuses or no longer knows, or a dating category the
   * profile catalogue does not offer there. No sensitive field, no lookup.
   */
  async restrictedFor(
    country: string | undefined,
    fields: readonly FormField[],
  ): Promise<Set<string>> {
    const declared = fields.filter((field) => field.sensitive !== undefined);
    if (declared.length === 0) return new Set();
    const context = country === undefined ? {} : { region: country };
    const [rules, regionRefused] = await Promise.all([
      this.config.get('rsvp.form_sensitive_fields', context),
      this.regionRefused(country),
    ]);
    const byKey = new Map<string, SensitiveFieldRule>(rules.map((rule) => [rule.key, rule]));
    return new Set(
      declared
        .filter((field) => {
          const key = field.sensitive ?? '';
          const rule = byKey.get(key);
          return rule === undefined || !rule.allowed || regionRefused.has(key);
        })
        .map((field) => field.id),
    );
  }

  /** The dating categories this country's catalogue does not offer. */
  private async regionRefused(country: string | undefined): Promise<ReadonlySet<string>> {
    try {
      const offered = await this.regions.offeredIn(country);
      return new Set(SENSITIVE_PROFILE_FIELD_KEYS.filter((key) => !offered.has(key)));
    } catch (error) {
      this.logger.warn(
        'could not read the sensitive fields’ region rules; refusing all four: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return new Set(SENSITIVE_PROFILE_FIELD_KEYS);
    }
  }

  /** Fails **closed**: an unreadable flag is a builder that is off. */
  private async builderOn(actor: RsvpActor): Promise<boolean> {
    try {
      return await this.flags.isOn('registration_form_builder', actor.flags);
    } catch {
      return false;
    }
  }
}
