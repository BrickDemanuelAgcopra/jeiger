/**
 * The dating screens' sentences (P73), worded as the web's `messages/en.json`
 * `dating` section words them (P72) — so one match reads the same on both.
 *
 * Every table is keyed by a contracts enum and typed as a total `Record`, so a
 * member added to `MATCH_CHAT_LOCK_REASONS` or `DENY_REASONS` fails the
 * typecheck here rather than rendering a raw key; `test/dating-copy.test.ts`
 * sweeps the runtime lists too. Nothing here names a plan: the upgrade notice
 * says *which step refused* (PDD §6), never what to buy.
 */

import type {
  DenyReason,
  FirstMoveKey,
  IdDocumentType,
  MatchChatLockReason,
  MatchStatus,
  PersonVerificationStatus,
} from '@jeiger/contracts';

export const FIRST_MOVE_COPY: Readonly<Record<FirstMoveKey, (name: string) => string>> = {
  made: () => 'The first move has been made.',
  you: () => 'You make the first move.',
  them: (name) => `${name} makes the first move.`,
  either: () => 'Either of you can write first.',
  bypass: () => 'Either of you can write first — an Opening Move opens this chat.',
  expired: () => 'This match expired before anyone wrote.',
  unmatched: () => 'This match has ended.',
  mode_off: () => 'This match is paused while Date Mode is off.',
};

export const LOCK_COPY: Readonly<Record<MatchChatLockReason, (name: string) => string>> = {
  first_move: (name) => `${name} makes the first move. You can reply once they have written.`,
  expired: () => 'This match expired. Rematch from your matches to reopen it.',
  unmatched: () => 'This match has ended, so the chat is closed.',
  mode_off: () => 'The chat is paused while Date Mode is off.',
};

export const MATCH_STATUS_COPY: Readonly<Record<MatchStatus, string>> = {
  active: 'Active',
  expired: 'Expired',
  unmatched: 'Ended',
};

const UPGRADE_COPY: Readonly<Record<DenyReason, (feature: string) => string>> = {
  plan: (feature) => `${feature} is part of a paid plan.`,
  flag: (feature) => `${feature} is not available yet.`,
  geo: (feature) => `${feature} is not available where you are.`,
  mode: (feature) => `${feature} needs Date Mode on.`,
  role: (feature) => `${feature} is not available to this account.`,
  quota: (feature) => `You have used your ${feature} for now.`,
};

/** The upgrade notice's sentence for a refusal — worded by the step, never by a plan. */
export function upgradeSentence(feature: string, reason: string | undefined): string {
  const worded = UPGRADE_COPY[reason as DenyReason] as ((f: string) => string) | undefined;
  return worded === undefined ? `${feature} is not available right now.` : worded(feature);
}

/** "23 h 12 min left to write first." */
export function timeLeftSentence(hours: number, minutes: number): string {
  return `${String(hours)} h ${String(minutes)} min left to write first.`;
}

/** A credit balance in words: unknown, unlimited, or a count. */
export function creditsSentence(credits: number | null): string {
  if (credits === null) return 'balance unavailable';
  if (credits === Number.POSITIVE_INFINITY) return 'unlimited';
  return credits === 0 ? 'none left' : `${String(credits)} left`;
}

/** The like quota line under the deck. */
export function likesSentence(likes: {
  readonly unlimited: boolean;
  readonly limit: number | null;
  readonly remaining: number | null;
}): string {
  if (likes.unlimited) return 'Unlimited likes.';
  if (likes.limit === null || likes.remaining === null) {
    return 'Likes are not available right now; you can still pass.';
  }
  if (likes.remaining === 0) return 'No likes left today.';
  return likes.remaining === 1
    ? '1 like left today.'
    : `${String(likes.remaining)} likes left today.`;
}

export const VERIFICATION_STATUS_COPY: Readonly<Record<PersonVerificationStatus, string>> = {
  processing: 'We are checking your submission.',
  provider_pending: 'Waiting for the verification provider.',
  review: 'A person is reviewing it.',
  approved: 'Approved.',
  rejected: 'Not approved.',
  resubmit: 'Please try again.',
  expired: 'The last attempt expired.',
  revoked: 'Your verification was withdrawn; please verify again.',
};

/** Every blocked reason but `already_verified`, which is drawn as "Verified." instead. */
export const VERIFICATION_BLOCKED_COPY: Readonly<Record<string, string>> = {
  unavailable: 'Verification is not available right now.',
  in_progress: 'An attempt is already in progress.',
  retry_limit: 'You have used your attempts for now.',
};

export const ID_DOCUMENT_COPY: Readonly<Record<IdDocumentType, string>> = {
  PASSPORT: 'Passport',
  ID_CARD: 'ID card',
  DRIVERS_LICENSE: "Driver's licence",
  RESIDENCE_PERMIT: 'Residence permit',
};

/**
 * Where there is nothing to buy (P78): no store on this device or build, or no
 * pack of this kind sold at this store. A sentence, not a disabled button (q440).
 */
export const BUY_MORE_UNAVAILABLE = 'Buying more is not available in this app right now.';
