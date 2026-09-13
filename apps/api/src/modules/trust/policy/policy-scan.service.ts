/**
 * The policy scan, rules-only — feature map §31 row 5 (`TS-1`; `TS-3` is P85).
 *
 * `rules-only.pass.ts` took this posture for media in P17 and the argument is
 * the same one: `TS-3`'s detectors — spam, fake profiles, scam solicitation,
 * hate, the Deception Detector — are P85's, none of them exists, and none of
 * them is invented here. What exists instead is the *deterministic* half, which
 * would still be worth running after P85 lands because a model is the wrong
 * tool for "this listing has a phone number in the description".
 *
 * ## Three rules, and all three are things a model would be worse at
 *
 * 1. **Contact details in free text.** An email address or a phone number in a
 *    business description is §26's "route the lead through us" being routed
 *    around, and it is a regular expression rather than a judgement.
 * 2. **External links.** Not wrong, and not a refusal — a reviewer wants to
 *    know before they click.
 * 3. **Prohibited terms** — feature map §10's "flagged keywords", added by P42.
 *
 * ## The wordlist is configuration, and P42 is what changed
 *
 * P25 wrote here that `prohibited_term` was "deliberately not produced",
 * because "a wordlist is a *policy* document that differs by jurisdiction,
 * brand and language — seeding one would be shipping a product decision as
 * code". That argument was about the *contents* of the list and it still
 * stands: `moderation.prohibited_terms` ships **empty**, and until somebody
 * writes a term this rule finds nothing, exactly as it did before.
 *
 * What P42 added is the mechanism, because feature map §10 asks the group
 * approval queue for "flagged keywords" and the alternative was a second
 * wordlist scanner inside `modules/group` — which would leave the business
 * submission queue without one and give the platform two answers to "is this
 * word allowed". One list, one scanner, both queues.
 *
 * Terms are matched **case-insensitively on a word boundary**, so a term is
 * written in the config row as a word rather than as a pattern: an operator
 * adding `scam` should not thereby flag every listing that mentions
 * Scampston. A term containing a space or a hyphen matches as a phrase.
 *
 * `repeated_submission` is still not produced here, and still for P25's reason:
 * it is answered better by the queue owner, which has its own duplicate
 * thresholds and its own queue. A second, weaker duplicate check here would be
 * a second answer to one question.
 *
 * ## Confidence is always 1, today
 *
 * Every finding here comes from a rule that either matched or did not, so it
 * scores 1. `PolicyFinding.confidence` exists for P85, whose detectors are
 * scored and whose thresholds live in `moderation.thresholds`. Emitting 1 now
 * rather than leaving the field out is what lets a console sort a mixed list
 * the day both kinds coexist.
 *
 * ## It never throws and never blocks
 *
 * A queue that stopped accepting submissions because an advisory scan was
 * unwell would be an outage caused by a feature whose whole job is to be
 * helpful. Every failure resolves to "no findings", logged.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { ConfigContext, PolicyFinding, PolicyScanResult } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import type { PolicyScanPort, PolicyScanSubject } from './policy-scan.port.js';

/**
 * Deliberately loose, and that is correct for an *advisory* signal: a reviewer
 * shown a false positive loses a glance, and a missed contact detail loses a
 * lead.
 */
const EMAIL = String.raw`[\w.+-]+@[\w-]+\.[\w.-]{2,}`;
/** Seven or more digits with the usual separators — an international number, loosely. */
const PHONE = String.raw`(?:\+?\d[\s().-]?){7,}\d`;
const URL = String.raw`\bhttps?:\/\/[^\s<>"']+`;

/** How much of a match a reviewer is shown. Never the whole field. */
const EXCERPT_MAX = 120;

/** Findings past this per field are dropped: a reviewer needs a signal, not a dump. */
const MAX_FINDINGS_PER_RULE = 5;

@Injectable()
export class PolicyScanService implements PolicyScanPort {
  private readonly logger = new Logger(PolicyScanService.name);

  constructor(private readonly config: ConfigStore) {}

  async scan(subject: PolicyScanSubject, context: ConfigContext = {}): Promise<PolicyScanResult> {
    try {
      const findings: PolicyFinding[] = [];
      const terms = await this.config.get('moderation.prohibited_terms', context);

      for (const [field, value] of Object.entries(subject.fields)) {
        if (typeof value !== 'string' || value.trim().length === 0) continue;

        findings.push(
          ...match(value, field, EMAIL, 'contact_details'),
          ...match(value, field, PHONE, 'contact_details'),
          ...match(value, field, URL, 'external_link'),
          ...matchTerms(value, field, terms),
        );
      }

      return {
        findings,
        score: findings.reduce((worst, finding) => Math.max(worst, finding.confidence), 0),
      };
    } catch (error) {
      this.logger.warn(
        `policy scan of ${subject.surface} could not run; reporting no findings: ${messageOf(error)}`,
      );
      return { findings: [], score: 0 };
    }
  }
}

/**
 * A fresh `RegExp` per call.
 *
 * A shared `g` pattern carries `lastIndex` between calls, so a module-level
 * constant would silently skip matches on every second field it was used
 * against — the classic sticky-regex bug, and one that would show up as "the
 * scan misses things sometimes".
 */
function match(
  value: string,
  field: string,
  source: string,
  kind: PolicyFinding['kind'],
): PolicyFinding[] {
  const matches = value.match(new RegExp(source, 'giu'));
  if (matches === null) return [];

  return matches.slice(0, MAX_FINDINGS_PER_RULE).map((hit) => ({
    kind,
    field,
    excerpt: hit.slice(0, EXCERPT_MAX),
    confidence: 1,
  }));
}

/**
 * The `prohibited_term` rule — feature map §10's "flagged keywords".
 *
 * Word-boundary matching so an operator's `scam` does not flag "Scampston", and
 * `escapeRegExp` because the list is administrator-supplied text rather than a
 * pattern: a term containing `(` would otherwise be a syntax error that took
 * the whole scan down, and one containing `.*` would flag everything.
 *
 * The excerpt is the term as it appears in the text, not the term as
 * configured, so a reviewer sees what was actually written.
 */
function matchTerms(value: string, field: string, terms: readonly string[]): PolicyFinding[] {
  if (terms.length === 0) return [];

  const pattern = terms.map((term) => escapeRegExp(term)).join('|');
  return match(value, field, String.raw`\b(?:` + pattern + String.raw`)\b`, 'prohibited_term');
}

/**
 * Every character `RegExp` gives meaning to, made literal.
 *
 * `-` and `/` are deliberately **not** escaped: neither is special outside a
 * character class, and `\-` is an *invalid escape* under the `u` flag — which
 * would turn an administrator writing `get-rich` into a `SyntaxError` that took
 * the whole scan down. Found by the unit test, which is why the hyphen case is
 * a test rather than an assumption.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
