/**
 * The Super Admin's user console and impersonation (`AUTH-7`, `CFG-2`).
 *
 * Feature map §1 gives three rows this file is the wire shape of — "Suspend,
 * ban, unban, reinstate, enforcement console", "Secure admin impersonation with
 * audit" and the support console's "user search (ID/phone/email)" — and §38
 * gives the business team's columns: "team invite/remove, location access, job
 * title, per-module access, audit".
 *
 * **A reason is mandatory on every one of them.** Not validation for its own
 * sake: `admin_audit` is append-only and read months later by somebody who was
 * not there, and a suspension with no reason beside it is a decision nobody can
 * review. The P13 acceptance criterion "impersonation without reason → 400" is
 * this schema, and the same rule is applied to the four status changes because
 * there is no argument for it holding on one and not the others.
 *
 * **The console never renders an identifier it was not given.** `AdminUserSummary`
 * carries no address and no phone number — an operator who already knows one can
 * *search* by it (the blind index makes that an equality lookup), and an
 * operator browsing the queue cannot read identifiers out of it in bulk. That is
 * the same asymmetry `users.email_index` exists to provide and the same choice
 * `AdminDataRequestsController` already made.
 */

import { z } from 'zod';
import { AuthTokensSchema, UserStatusSchema, UserTypeSchema } from './identity.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { BUSINESS_MODULES, BusinessModuleSchema, RoleAssignmentSchema } from './rbac.js';

/**
 * How long an administrative reason must be.
 *
 * A floor rather than a format: ten characters refuses "spam" and "test" while
 * accepting "ticket 4471" and "policy 3.2 breach", which is the shortest useful
 * thing an operator actually types. The number is also a config row
 * (`security.impersonation_reason_min_length`) so it can be tightened without a
 * deploy; this constant is the schema's floor and the config value may only
 * raise it, the same arrangement `security.password_min_length` has.
 */
export const ADMIN_REASON_MIN_LENGTH = 10;
export const ADMIN_REASON_MAX_LENGTH = 500;

export const AdminReasonSchema = z
  .string()
  .trim()
  .min(
    ADMIN_REASON_MIN_LENGTH,
    `A reason of at least ${ADMIN_REASON_MIN_LENGTH} characters is required.`,
  )
  .max(ADMIN_REASON_MAX_LENGTH);

/*
 * ---------------------------------------------------------------------------
 * Search and read
 * ---------------------------------------------------------------------------
 */

/**
 * `GET /admin/users?identifier=…` or `?id=…`.
 *
 * One of the two, never both and never neither. `identifier` is an address or
 * an E.164 number — the server tells them apart by the leading `+`, exactly as
 * the data-request console does — and is resolved through the blind index, so
 * it is an exact-match lookup and cannot be used to browse.
 */
export const AdminUserSearchSchema = z
  .object({
    id: IdSchema.optional(),
    identifier: z.string().trim().min(3).max(320).optional(),
  })
  .strict()
  .refine((value) => (value.id === undefined) !== (value.identifier === undefined), {
    message: 'Search by exactly one of id or identifier.',
  });
export type AdminUserSearch = z.infer<typeof AdminUserSearchSchema>;

/** What the support console shows about one account. */
export const AdminUserSummarySchema = z
  .object({
    id: IdSchema,
    userType: UserTypeSchema,
    status: UserStatusSchema,
    displayName: z.string().nullable(),
    country: CountryCodeSchema.nullable(),
    locale: z.string().nullable(),
    emailVerified: z.boolean(),
    phoneVerified: z.boolean(),
    /** True when the account holds an address at all; never the address itself. */
    hasEmail: z.boolean(),
    hasPhone: z.boolean(),
    createdAt: IsoDateTimeSchema,
    /** `AUTH-6`'s soft delete, so the console can offer a restore. */
    deletedAt: IsoDateTimeSchema.nullable(),
    restoreUntil: IsoDateTimeSchema.nullable(),
    /** Live refresh-token families, so an operator can see whether anyone is signed in. */
    activeSessions: z.int().nonnegative(),
    roles: z.array(RoleAssignmentSchema),
  })
  .strict();
export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>;

/*
 * ---------------------------------------------------------------------------
 * Enforcement
 * ---------------------------------------------------------------------------
 */

/**
 * Feature map §1's four verbs, exactly.
 *
 * `unban` and `reinstate` both return an account to `active` and are kept
 * apart because the *record* differs: unbanning reverses a ban, reinstating
 * lifts a suspension, and an audit log that called both "reinstate" would make
 * an appeal impossible to reconstruct. The server refuses the pairing that
 * makes no sense — `unban` on a suspended account, `reinstate` on a banned one.
 */
export const USER_STATUS_ACTIONS = ['suspend', 'ban', 'unban', 'reinstate'] as const;
export const UserStatusActionSchema = z.enum(USER_STATUS_ACTIONS);
export type UserStatusAction = z.infer<typeof UserStatusActionSchema>;

export const UserStatusChangeSchema = z
  .object({
    action: UserStatusActionSchema,
    reason: AdminReasonSchema,
  })
  .strict();
export type UserStatusChange = z.infer<typeof UserStatusChangeSchema>;

/** Why a status change was refused. Returned to the operator, who is trusted. */
export const USER_STATUS_DENY_REASONS = [
  /** No such account. */
  'not_found',
  /** The account is already in that state; nothing to do. */
  'already',
  /** `unban` on an account that is not banned, or `reinstate` on one that is. */
  'wrong_state',
  /** An account being erased is not an account to suspend or reinstate. */
  'deleted',
  /** An operator may not enforce against themselves. */
  'self',
] as const;
export const UserStatusDenyReasonSchema = z.enum(USER_STATUS_DENY_REASONS);
export type UserStatusDenyReason = z.infer<typeof UserStatusDenyReasonSchema>;

/*
 * ---------------------------------------------------------------------------
 * Impersonation
 * ---------------------------------------------------------------------------
 */

/**
 * `POST /admin/users/:id/impersonation`.
 *
 * A reason and nothing else. The duration is not the operator's to choose —
 * `security.impersonation_ttl_minutes` is a config row, because a support agent
 * asked how long they need will always answer "longer".
 */
export const ImpersonationStartSchema = z.object({ reason: AdminReasonSchema }).strict();
export type ImpersonationStart = z.infer<typeof ImpersonationStartSchema>;

/**
 * What starting one answers with.
 *
 * A real token pair for a real, revocable session — so stopping it is a
 * revocation rather than an act of faith — plus the banner the client is
 * required to show. `refreshToken` is deliberately absent from `tokens`: an
 * impersonation must expire, and a rotatable refresh token is the one thing
 * that would let it outlive its window.
 */
export const ImpersonationBannerSchema = z
  .object({
    /** Always true. Present so a client renders the banner from data, not a route. */
    impersonating: z.literal(true),
    actorId: IdSchema,
    subjectId: IdSchema,
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type ImpersonationBanner = z.infer<typeof ImpersonationBannerSchema>;

export const ImpersonationSessionSchema = z
  .object({
    sessionId: IdSchema,
    banner: ImpersonationBannerSchema,
    tokens: AuthTokensSchema.omit({ refreshToken: true, refreshTokenExpiresAt: true }),
  })
  .strict();
export type ImpersonationSession = z.infer<typeof ImpersonationSessionSchema>;

/** Why an impersonation was refused. */
export const IMPERSONATION_DENY_REASONS = [
  'not_found',
  /**
   * The reason was shorter than `security.impersonation_reason_min_length`.
   *
   * Separate from the schema's own 400 because an administrator may raise the
   * floor above `ADMIN_REASON_MIN_LENGTH`, and a caller told only "invalid" by
   * a schema that accepted the same string yesterday has nothing to act on.
   */
  'reason_too_short',
  /** The subject holds an internal role. Impersonating one would launder privilege. */
  'internal_role',
  /** The account is banned or being erased; there is nothing to support. */
  'not_active',
  /** An operator impersonating themselves is a way to hide an action, not to help. */
  'self',
  /** This session is itself an impersonation. */
  'already_impersonating',
] as const;
export const ImpersonationDenyReasonSchema = z.enum(IMPERSONATION_DENY_REASONS);
export type ImpersonationDenyReason = z.infer<typeof ImpersonationDenyReasonSchema>;

/*
 * ---------------------------------------------------------------------------
 * Business teams (feature map §38)
 * ---------------------------------------------------------------------------
 */

/**
 * `POST /businesses/:businessId/team`.
 *
 * `locationIds` is §38's "location access": empty means every location of this
 * business, which is the right default for the single-location case that is
 * most of them. `modules` narrows *within* the role — a Manager restricted to
 * `['inbox']` holds the Manager role and reaches one screen — and empty means
 * "everything the role allows", so the role stays the thing that grants and the
 * module list only ever takes away.
 */
export const BusinessTeamInviteSchema = z
  .object({
    userId: IdSchema,
    role: z.string().min(1),
    jobTitle: z.string().trim().min(1).max(80).optional(),
    locationIds: z.array(IdSchema).max(200).default([]),
    modules: z.array(BusinessModuleSchema).max(BUSINESS_MODULES.length).default([]),
  })
  .strict();
export type BusinessTeamInvite = z.infer<typeof BusinessTeamInviteSchema>;

export const BusinessTeamMemberSchema = RoleAssignmentSchema.extend({
  modules: z.array(BusinessModuleSchema),
}).strict();
export type BusinessTeamMember = z.infer<typeof BusinessTeamMemberSchema>;
