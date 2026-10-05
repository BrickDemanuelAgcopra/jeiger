/**
 * `EMAIL_ADS` — which sponsored units one page of one email send carries
 * (P106e · `MON-3`; feature map §39 "Email & newsletter advertising";
 * ADR-166 §4).
 *
 * Asked by the **sender** of an email-ad template (`EMAIL_AD_TEMPLATES`) before
 * it triggers, because the dispatcher renders in `notification-worker`, which
 * composes no ads module. Injected `@Optional()`: a root without `AdsModule`
 * sends every email without advertising.
 *
 * The answer partitions the page into **groups**, one per distinct set of
 * units; the sender triggers once per group with that group's `ads` variable.
 * The same request asked again (a retried page) answers the same groups — the
 * fill remembers what it decided — so a group's trigger key stays the same and
 * nobody receives a page twice.
 *
 * **It never throws.** An advertisement is the last thing that may stop a
 * newsletter: anything that fails answers one group with no units.
 */

import type { EmailAdsVariables } from '@jeiger/contracts';

export const EMAIL_ADS = Symbol.for('jeiger:ads:email-ads');

export interface EmailAdFillRequest {
  readonly templateKey: string;
  /** Unique per page of a send and stable across its retries — the page's trigger key. */
  readonly sendKey: string;
  /** Accounts only: a unit is for a member, and premium is asked per account. */
  readonly userIds: readonly string[];
  /** ISO-3166-1 alpha-2 of the send's place: the switch and the cap are asked there. */
  readonly country: string | null;
  readonly now?: Date | undefined;
}

export interface EmailAdGroup {
  /** `none` for the recipients given no unit; otherwise stable for the same units. */
  readonly key: string;
  readonly userIds: readonly string[];
  readonly ads: EmailAdsVariables;
}

export interface EmailAdFill {
  /** Every requested account in exactly one group. */
  readonly groups: readonly EmailAdGroup[];
}

export interface EmailAdsPort {
  unitsFor(request: EmailAdFillRequest): Promise<EmailAdFill>;
}

/** The group key of recipients given no unit. */
export const NO_EMAIL_AD_GROUP = 'none';
