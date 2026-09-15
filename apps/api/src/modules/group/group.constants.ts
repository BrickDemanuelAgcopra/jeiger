/**
 * The names and numbers this module writes into `admin_audit`, and the two
 * ceilings that are engineering bounds rather than product rules.
 *
 * In one file for the reason `business.constants.ts` gives: an audit action
 * typed as a literal at the call site is a string that gets misspelt once and
 * silently splits an audit trail in two.
 */

/**
 * How many existing groups the duplicate-detection engine will score against
 * one new one.
 *
 * A ceiling on work, not a product rule, so it is a constant rather than a
 * `config` row — the same argument `DUPLICATE_CANDIDATE_LIMIT` and the throttle
 * buckets make. Two hundred is far more than a trigram query returns for a real
 * group name, and it bounds the one case that matters: a group called "Book
 * Club".
 */
export const GROUP_DUPLICATE_CANDIDATE_LIMIT = 200;

/**
 * How many groups a reindex page loads at once.
 *
 * Matches what `ReindexService` asks for; declared here so the batched reads in
 * `GroupStore` have a documented size to be sized against.
 */
export const GROUP_INDEX_BATCH_SIZE = 500;

/**
 * The dotted verbs this module writes to `admin_audit`.
 *
 * **The organizer's own writes are audited too**, not just the administrator's,
 * and the reason is `TASK-033`'s: `admin_audit` is append-only by database
 * trigger and is already the answer to "who changed this?", so §10's "member
 * activity" is a *scoped read* of it rather than a second table that could
 * disagree with it. `GroupActivityService` is that read.
 *
 * Every verb here is one somebody could later be asked to account for: who let
 * this person in, who banned them, who made this group private, who handed it
 * over. Reads are not audited, and neither is a member's own join — a request
 * to join is recorded by the row it creates, and auditing it would put a
 * `admin_audit` entry on every button press in the product.
 */
export const GROUP_AUDIT_ACTIONS = {
  create: 'group.create',
  update: 'group.update',
  privacySet: 'group.privacy.set',
  topicsSet: 'group.topics.set',
  questionsSet: 'group.questions.set',
  statusChange: 'group.status.change',
  decide: 'group.decide',
  transfer: 'group.transfer',
  memberDecide: 'group.member.decide',
  memberRemove: 'group.member.remove',
  memberBan: 'group.member.ban',
  memberReinstate: 'group.member.reinstate',
  memberTitle: 'group.member.title',
  // P50 · GRP-4: an administrator revoking, or restoring, an organizer's recognitions.
  reputationSuppress: 'group.reputation.suppress',
  reputationRestore: 'group.reputation.restore',
} as const;

export const GROUP_ENTITY_TYPES = {
  group: 'group',
  member: 'group_member',
  // P50.
  organizerReputation: 'organizer_reputation',
} as const;

/** The surface name the policy scan logs a group submission under. */
export const GROUP_POLICY_SURFACE = 'group';
