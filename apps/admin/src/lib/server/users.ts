import 'server-only';

/**
 * The Users console's reads (`AUTH-7`, feature map §38, §40 Users).
 *
 * ## There is no "list all users", and that is the design
 *
 * `GET /admin/users` takes **exactly one** of `id` or `identifier` and resolves
 * an address or number through the blind index. `AdminUserSearchSchema` refines
 * that, so it is an exact-match lookup that cannot be used to browse. Email and
 * phone are column-encrypted with a keyed blind index as the only way in — a
 * `LIKE` over them is not slow, it is impossible.
 *
 * That shapes the whole console. §40's seven Users sub-sections (Consumers,
 * Business Owners/Staff, Organizers, Plus/Premium, Elite/Recognitions,
 * Verification, Suspended/Banned) are **cohort views**, and none of them has an
 * API yet. They were filed under TASK-089's analytics read models until P89c
 * built those and found the two are different things: a cohort is a **list of
 * people**, while the analytics module names nobody by design (ADR-115 — no
 * account column, a HyperLogLog for active users, no `AUTH-6` contributor). So
 * each now names the open question that records who lists it (PRD §12 q722)
 * rather than a task that will not. Each renders the search, an explanation of
 * what the cohort is, and that pointer — rather than an empty table implying
 * there is nobody in it, which is the one thing a support agent must not be
 * shown.
 *
 * Recorded as a PRD §12 open question so the decision is visible rather than
 * inferred from an absence.
 */

import type { AdminUserSummary } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One account by id. */
export async function userById(id: string): Promise<ReadResult<AdminUserSummary>> {
  return readApi<AdminUserSummary>(`/admin/users/${encodeURIComponent(id)}`);
}

/**
 * One account by id or by address/number.
 *
 * The server tells an address from a number by the leading `+`, exactly as the
 * data-request console does, so the console sends whatever was typed and does
 * not try to classify it. A UUID goes as `id`; anything else as `identifier`.
 */
export async function findUser(term: string): Promise<ReadResult<AdminUserSummary>> {
  const trimmed = term.trim();
  const byId = UUID.test(trimmed);

  return readApi<AdminUserSummary>(
    `/admin/users${queryString(byId ? { id: trimmed } : { identifier: trimmed })}`,
  );
}

/**
 * Any version-4-shaped UUID.
 *
 * Only used to pick which query parameter to send. A wrong guess is a 404 from
 * the API rather than a wrong answer — the blind index will not match a UUID
 * and no account's identifier is one — so this can be permissive.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * The §40 Users cohorts, and why each has no list yet.
 *
 * Data rather than seven near-identical pages. The `criterion` is what the
 * cohort *is*, stated from the feature map rather than invented here, so the
 * screen can be honest about what it would show — and `plannedIn` names the
 * task that will make it showable.
 */
export interface UserCohort {
  readonly slug: string;
  readonly label: string;
  readonly criterion: string;
  readonly plannedIn: string;
}

/*
 * Six, not seven. **Elite/Recognitions has its own page** since P85e: it was
 * the one cohort whose `plannedIn` named a task that has now landed, and
 * `/admin/badges` answers the query the rest still lack. Next resolves a static
 * segment before a dynamic one, so `users/elite-recognitions/page.tsx` takes
 * that slug and this table is exactly the cohorts that are still sentences.
 *
 * Leaving the row here would have left a sentence nothing can reach, which is
 * the quieter half of the same mistake as a nav node claiming to be built.
 */
export const USER_COHORTS: readonly UserCohort[] = [
  {
    slug: 'consumers',
    label: 'Consumers',
    criterion: '`users.user_type = consumer` — the default for every self-registered account.',
    plannedIn: 'PRD §12 q722',
  },
  {
    slug: 'business-owners-staff',
    label: 'Business Owners/Staff',
    criterion:
      'Holders of a business-scoped role (Owner through Billing Only), from `user_roles` at a business scope.',
    plannedIn: 'PRD §12 q722',
  },
  {
    slug: 'organizers',
    label: 'Organizers',
    criterion: 'Holders of a group- or network-scoped role — feature map §10.',
    plannedIn: 'PRD §12 q722',
  },
  {
    slug: 'plus-premium',
    label: 'Plus/Premium',
    criterion: 'Accounts with an active paid subscription — feature map §29, `subscriptions`.',
    plannedIn: 'PRD §12 q722',
  },
  {
    slug: 'verification',
    label: 'Verification',
    criterion:
      'Accounts in the selfie/government-ID review queue — feature map §30 (`VER-1`, `VER-2`).',
    plannedIn: 'TASK-070',
  },
  {
    slug: 'suspended-banned',
    label: 'Suspended/Banned',
    criterion: '`users.status` of `suspended` or `banned`, set through this console and audited.',
    plannedIn: 'PRD §12 q722',
  },
];

/** The cohort for a §40 sub-section slug, or `undefined`. */
export function cohortBySlug(slug: string): UserCohort | undefined {
  return USER_COHORTS.find((cohort) => cohort.slug === slug);
}

export type { AdminUserSummary };
