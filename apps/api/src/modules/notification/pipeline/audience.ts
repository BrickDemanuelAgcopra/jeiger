/**
 * Step 3 of PDD §12: audience resolution.
 *
 * The rule is `flag-evaluator.ts`'s, deliberately restated in the same words so
 * the two cannot drift:
 *
 *  - **A dimension that is absent constrains nothing.** `{}` matches everyone.
 *  - **A dimension that is present must match**, and a recipient who cannot
 *    answer it **fails** it. A template restricted to `countries: ['CA']` does
 *    not reach a recipient whose country is unknown — deny-by-default
 *    (CLAUDE.md, Security). The alternative sends a regionally-gated message
 *    (Opening Moves in CA, `VER-1`'s mandatory-verification regions) to every
 *    recipient the engine happens to know nothing about, which is most of them
 *    for an invitation to an email address.
 *  - **AND across dimensions, OR within one.**
 *
 * Pure, and takes no services: an audience decision is a function of the rule
 * and the recipient, and keeping it that way is what makes the matrix below
 * testable without a database.
 */

import type { AudienceRule } from '@jeiger/contracts';

import type { NotificationRecipient } from '../notification.types.js';

/**
 * Match a locale against a rule's list.
 *
 * Language-first: a rule naming `en` matches a recipient on `en-GB`, because a
 * template family is chosen by language and the region tag is a refinement. The
 * reverse is not true — a rule naming `en-GB` does not match `en`, because an
 * administrator who wrote the region meant it.
 */
export function localeMatches(ruleLocale: string, recipientLocale: string): boolean {
  const rule = ruleLocale.toLowerCase();
  const recipient = recipientLocale.toLowerCase();
  return recipient === rule || recipient.startsWith(`${rule}-`);
}

/**
 * Does this recipient fall inside the template's audience?
 *
 * @param rule the template's `audience_rule`; `{}` matches everyone.
 */
export function matchesAudience(rule: AudienceRule, recipient: NotificationRecipient): boolean {
  if (rule.countries !== undefined) {
    // Exact, upper-case comparison: `CountryCodeSchema` already fixes the case
    // on the way in, and a "close enough" match on a legal boundary is not a
    // kindness.
    if (recipient.country === undefined) return false;
    if (!rule.countries.includes(recipient.country)) return false;
  }

  if (rule.locales !== undefined) {
    if (recipient.locale === undefined) return false;
    const locale = recipient.locale;
    if (!rule.locales.some((candidate) => localeMatches(candidate, locale))) return false;
  }

  if (rule.userTypes !== undefined) {
    if (recipient.userType === undefined) return false;
    if (!rule.userTypes.includes(recipient.userType)) return false;
  }

  return true;
}
