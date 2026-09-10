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
 * ## Two rules, and both are things a model would be worse at
 *
 * 1. **Contact details in free text.** An email address or a phone number in a
 *    business description is §26's "route the lead through us" being routed
 *    around, and it is a regular expression rather than a judgement.
 * 2. **External links.** Not wrong, and not a refusal — a reviewer wants to
 *    know before they click.
 *
 * Two of the four `POLICY_FINDING_KINDS` are deliberately not produced here.
 * `prohibited_term` needs a wordlist, and a wordlist is a *policy* document
 * that differs by jurisdiction, brand and language — seeding one would be
 * shipping a product decision as code, the rule `profile.display_name_pattern`
 * records ("it is a **shape**, not a wordlist: display-name moderation is Trust
 * & Safety's"). `repeated_submission` is already answered better by the queue
 * owner: `modules/business` has `business.duplicate_thresholds` and its own
 * duplicate queue, and a second, weaker duplicate check here would be a second
 * answer to one question. Both kinds stay in the vocabulary so P85 and P42 have
 * a name to emit under.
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
import type { PolicyFinding, PolicyScanResult } from '@jeiger/contracts';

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

  async scan(subject: PolicyScanSubject): Promise<PolicyScanResult> {
    try {
      const findings: PolicyFinding[] = [];

      for (const [field, value] of Object.entries(subject.fields)) {
        if (typeof value !== 'string' || value.trim().length === 0) continue;

        findings.push(
          ...match(value, field, EMAIL, 'contact_details'),
          ...match(value, field, PHONE, 'contact_details'),
          ...match(value, field, URL, 'external_link'),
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
