/**
 * `EMAIL_CHALLENGE` — prove an email address with a one-time code, for a
 * module outside identity (TASK-173 · `RSVP-7`; PRD §12 q1262, q1275): the
 * rsvp module's Meetup share-link guests. A port, because no module injects an
 * identity service; the rules are `EmailChallengeService`'s header.
 */

import type {
  EmailChallengePurpose,
  EmailChallengeStart,
  EmailChallengeVerify,
} from './email-challenge.service.js';

export const EMAIL_CHALLENGE = Symbol.for('jeiger.identity.email-challenge');

export interface EmailChallengePort {
  start(input: {
    readonly email: string;
    readonly purpose: EmailChallengePurpose;
    readonly displayName?: string | undefined;
    /** The caller's address, raw; identity hashes it. */
    readonly ip: string | undefined;
  }): Promise<EmailChallengeStart>;
  verify(input: {
    readonly email: string;
    readonly purpose: EmailChallengePurpose;
    readonly code: string;
  }): Promise<EmailChallengeVerify>;
}

export type { EmailChallengePurpose, EmailChallengeStart, EmailChallengeVerify };
