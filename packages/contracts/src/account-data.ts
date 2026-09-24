/**
 * Deletion, erasure, data export and the activity trail (`AUTH-6`, `AUTH-8`).
 *
 * PRD `AUTH-6` — "Account deletion with 28-day restore window and
 * immediate-erasure request; GDPR/CCPA data export" — and `AUTH-8` —
 * "Activity/audit trail per user; login/device/location history where lawful".
 * PDD §15 adds the operational half: "GDPR/CCPA export jobs, 28-day soft delete
 * then hard erasure across Postgres, Cassandra, search and object store;
 * lawful-basis flags for location history".
 *
 * Three things are worth knowing before changing anything here.
 *
 * **A deletion is a state with a deadline, not an event.** The response carries
 * `restoreUntil` because that instant is the whole product feature: until it
 * passes the account can be brought back, and after it the account cannot be
 * recovered by anyone, support included.
 *
 * **The export document has a fixed frame and an open middle.** The sections
 * the identity module owns — the account, its credentials' *existence*, its
 * devices, its sessions, its history — are declared and strict. Everything
 * another module holds lands under `modules[<module name>]`, because the
 * builder must not know which tables anyone else owns (CLAUDE.md, Backend) and
 * because naming twenty-eight future modules' fields in a file that ships to
 * browsers would be worse than useless. Each module validates its own section
 * against a schema exported from here — {@link NotificationExportSectionSchema}
 * is the first — and `incompleteSections` names any that could not be built, so
 * a hole in the document is visible rather than silent.
 *
 * **`location` is nullable on every activity row, and `lawfulBasis` says why.**
 * `AUTH-8` is "location history *where lawful*", so the absence of a location
 * is a first-class, recorded outcome rather than a gap. The rule is the
 * region-scoped `privacy.location_history_lawful_basis` config row, and it fails
 * closed: no row, no basis, no location.
 */

import { z } from 'zod';
import { ClientPlatformSchema } from './identity.js';
import { pageOf } from './pagination.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Account deletion and restore (`AUTH-6`)
 * ---------------------------------------------------------------------------
 */

/**
 * What deleting an account answers with.
 *
 * `restoreUntil` is absolute rather than a number of days, for the reason every
 * other expiry in this package is: a client that computes `now + 28d` disagrees
 * with the server by however far its clock has drifted, and this is the date a
 * banner counts down to.
 */
export const AccountDeletionResponseSchema = z
  .object({
    deletedAt: IsoDateTimeSchema,
    restoreUntil: IsoDateTimeSchema,
    /**
     * How many sessions were ended. Deleting an account signs it out
     * everywhere, including the device that asked.
     */
    sessionsRevoked: z.int().nonnegative(),
  })
  .strict();
export type AccountDeletionResponse = z.infer<typeof AccountDeletionResponseSchema>;

/**
 * Why a deletion was refused, or a restore could not happen.
 *
 * - `window_expired` — `restore_until` has passed; there is nothing left.
 * - `not_deleted` — a restore was asked for on an account that is not deleted.
 * - `already_deleted` — a second deletion request. Idempotent in effect, named
 *   so the client can say "already scheduled for {{date}}" rather than "error".
 * - `erasure_pending` — an immediate-erasure request has been accepted, so the
 *   restore window no longer applies.
 */
export const ACCOUNT_LIFECYCLE_DENY_REASONS = [
  'window_expired',
  'not_deleted',
  'already_deleted',
  'erasure_pending',
] as const;
export const AccountLifecycleDenyReasonSchema = z.enum(ACCOUNT_LIFECYCLE_DENY_REASONS);
export type AccountLifecycleDenyReason = z.infer<typeof AccountLifecycleDenyReasonSchema>;

/** A deletion request. The reason is optional and free text, for the operator. */
export const AccountDeletionRequestSchema = z
  .object({
    /**
     * The account's password, re-entered.
     *
     * Required, and not because the session is in doubt: an account deletion is
     * irreversible after 28 days, and a borrowed unlocked laptop must not be
     * enough. Social-only accounts have no password, so it is optional in the
     * schema and demanded by the server only where one exists.
     */
    password: z.string().min(1).max(256).optional(),
    reason: z.string().max(1_000).optional(),
  })
  .strict();
export type AccountDeletionRequest = z.infer<typeof AccountDeletionRequestSchema>;

/*
 * ---------------------------------------------------------------------------
 * Change of address (`AUTH-3`, feature map §1 "Email verification")
 * ---------------------------------------------------------------------------
 */

/**
 * Asking to move the account to a different address.
 *
 * **The password is re-entered**, for the reason `AccountDeletionRequestSchema`
 * gives and one more: the address is a *recovery credential*. Whoever receives
 * mail at it can reset the password, so moving it is the single change that
 * most resembles handing the account over — and a borrowed unlocked laptop must
 * not be enough. Optional in the schema and demanded by the server only where a
 * password exists, so a social-only account is not locked out of its own
 * settings screen.
 *
 * Nothing changes when this is accepted. The new address has to be proved
 * reachable first, which is what `EmailChangeConfirmSchema` is for — an
 * unverified address adopted straight away would be a typo that locks somebody
 * out permanently.
 */
export const EmailChangeRequestSchema = z
  .object({
    email: z.email().max(320),
    password: z.string().min(1).max(256).optional(),
  })
  .strict();
export type EmailChangeRequest = z.infer<typeof EmailChangeRequestSchema>;

/**
 * What asking answers with — never the address, and never whether it was taken.
 *
 * `expiresAt` is what a "check your inbox" screen counts down to. There is no
 * field saying the new address is already registered: that would turn the
 * settings screen into an account-existence oracle for any address somebody
 * cares to type. A taken address gets the same answer as a free one and simply
 * no mail, which is the posture `RegistrationAvailability` already takes.
 */
export const EmailChangeResponseSchema = z.object({ expiresAt: IsoDateTimeSchema }).strict();
export type EmailChangeResponse = z.infer<typeof EmailChangeResponseSchema>;

/** Redeeming the link. Public, because it is clicked in a mail client. */
export const EmailChangeConfirmSchema = z
  .object({ token: z.string().trim().min(20).max(500) })
  .strict();
export type EmailChangeConfirm = z.infer<typeof EmailChangeConfirmSchema>;

/**
 * What confirming answers with.
 *
 * `sessionsRevoked` is on the wire because the screen has to explain why every
 * other device just signed out — a silent mass revocation reads as a bug, and
 * the user is about to see it happen.
 */
export const EmailChangeConfirmedSchema = z
  .object({
    email: z.email().max(320),
    changedAt: IsoDateTimeSchema,
    sessionsRevoked: z.int().nonnegative(),
  })
  .strict();
export type EmailChangeConfirmed = z.infer<typeof EmailChangeConfirmedSchema>;

/*
 * ---------------------------------------------------------------------------
 * Data requests — export, immediate erasure, support recovery
 * ---------------------------------------------------------------------------
 */

/**
 * The three things `data_requests` holds.
 *
 * One table and one admin queue, because feature map §38 gives the support
 * console one list — "moderation history, appeals, refunds, data requests" —
 * and because all three are the same shape: somebody asked for something about
 * an account, and an operator or a job has to finish it.
 *
 * - `export` — `AUTH-6` subject access: a signed, expiring download.
 * - `erasure` — `AUTH-6` "immediate-erasure request": waive the restore window.
 * - `recovery` — feature map §1 "Account recovery via support": a person who
 *   cannot sign in at all, asking a human for help.
 */
export const DATA_REQUEST_KINDS = ['export', 'erasure', 'recovery'] as const;
export const DataRequestKindSchema = z.enum(DATA_REQUEST_KINDS);
export type DataRequestKind = z.infer<typeof DataRequestKindSchema>;

/**
 * Where a request has got to.
 *
 * `ready` exists only for an export and is the state a download link is live
 * in; `completed` is an export whose link has expired or been used, an erasure
 * that has run, or a recovery an operator has closed. Keeping them apart is
 * what lets the console show "waiting for the user" separately from "done".
 */
export const DATA_REQUEST_STATUSES = [
  'pending',
  'processing',
  'ready',
  'completed',
  'failed',
  'rejected',
] as const;
export const DataRequestStatusSchema = z.enum(DATA_REQUEST_STATUSES);
export type DataRequestStatus = z.infer<typeof DataRequestStatusSchema>;

/**
 * One request, as its subject sees it.
 *
 * No object key, no token, no hash: the storage location of an export is a
 * bearer capability once combined with a bucket credential, and the download
 * token is single-use and only ever travels in the link that was emailed.
 */
export const DataRequestSchema = z
  .object({
    id: IdSchema,
    kind: DataRequestKindSchema,
    status: DataRequestStatusSchema,
    requestedAt: IsoDateTimeSchema,
    completedAt: IsoDateTimeSchema.nullable(),
    /** When the download stops working. Null for anything but a ready export. */
    downloadExpiresAt: IsoDateTimeSchema.nullable(),
    /** Size of the export document, so a client can warn before a mobile download. */
    sizeBytes: z.int().nonnegative().nullable(),
  })
  .strict();
export type DataRequest = z.infer<typeof DataRequestSchema>;

export const DataRequestListResponseSchema = z
  .object({ requests: z.array(DataRequestSchema) })
  .strict();
export type DataRequestListResponse = z.infer<typeof DataRequestListResponseSchema>;

/**
 * The same row in the Super Admin's subject-access-request manager
 * (feature map §1, "Subject-access-request manager").
 *
 * `userId` is nullable because a `recovery` request comes from somebody who
 * could not sign in, and may not match an account at all. The identifier they
 * claimed is **not** here in any form: it is stored as a ciphertext plus a
 * blind index, and rendering it back would turn this console into a way to
 * read addresses in bulk. An operator searches by it instead.
 */
export const AdminDataRequestSchema = DataRequestSchema.extend({
  userId: IdSchema.nullable(),
  /** What the requester said, or what an operator recorded when closing it. */
  note: z.string().max(2_000).nullable(),
  handledBy: IdSchema.nullable(),
}).strict();
export type AdminDataRequest = z.infer<typeof AdminDataRequestSchema>;

export const AdminDataRequestPageSchema = pageOf(AdminDataRequestSchema);
export type AdminDataRequestPage = z.infer<typeof AdminDataRequestPageSchema>;

/** Closing a request from the console. A reason is mandatory — it is audited. */
export const DataRequestDecisionSchema = z
  .object({
    status: z.enum(['completed', 'rejected']),
    note: z.string().min(1).max(2_000),
  })
  .strict();
export type DataRequestDecision = z.infer<typeof DataRequestDecisionSchema>;

/**
 * Asking support for help getting back in (feature map §1, last row).
 *
 * `@Public()`, and it answers 202 for every input — the same rule
 * `/auth/password/forgot` follows, and for the stronger version of the same
 * reason: this endpoint takes an address *or* a number, and confirming which
 * ones exist on a platform with a dating product is a disclosure in itself.
 */
export const AccountRecoveryRequestSchema = z
  .object({
    /** Whichever identifier the person remembers having used. */
    email: z.email().max(320).optional(),
    phone: z.string().trim().max(20).optional(),
    /** What happened, in their words. Reaches an operator, never a template. */
    note: z.string().min(1).max(2_000),
    captchaToken: z.string().min(1).max(4_096).optional(),
  })
  .strict()
  .refine(
    (value) => value.email !== undefined || value.phone !== undefined,
    'Give the email address or the phone number the account was registered with.',
  );
export type AccountRecoveryRequest = z.infer<typeof AccountRecoveryRequestSchema>;

/*
 * ---------------------------------------------------------------------------
 * The export document (`AUTH-6`)
 * ---------------------------------------------------------------------------
 */

/**
 * One file the export references but does not contain.
 *
 * PDD's "JSON + media manifest": photos and videos are not inlined — a
 * base64 image in a JSON document turns a 40 MB gallery into 55 MB of string
 * that no tool can open. The manifest names each object, its size, its type and
 * its SHA-256, and the download bundle carries the bytes beside the JSON.
 */
export const ExportMediaEntrySchema = z
  .object({
    key: z.string().min(1).max(1_024),
    contentType: z.string().min(1).max(255),
    sizeBytes: z.int().nonnegative(),
    /** Hex SHA-256, so the recipient can prove the bytes are the ones described. */
    sha256: z.string().regex(/^[0-9a-f]{64}$/u),
    uploadedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ExportMediaEntry = z.infer<typeof ExportMediaEntrySchema>;

/**
 * The exported document.
 *
 * `formatVersion` is present from the first export: a recipient holding a file
 * from a year ago must be able to tell which shape it is, and a document with
 * no version can only be identified by guessing.
 *
 * Every section is required. See the file header for why this schema is strict
 * — a module that stores something about a person adds its section here, or its
 * data is not exported and nobody notices.
 */
export const DataExportManifestSchema = z
  .object({
    formatVersion: z.literal(1),
    generatedAt: IsoDateTimeSchema,
    /** Which request produced it, so a support ticket can be tied to a file. */
    requestId: IdSchema,

    account: z
      .object({
        id: IdSchema,
        email: z.email().nullable(),
        phone: z.string().nullable(),
        displayName: z.string().nullable(),
        userType: z.string(),
        status: z.string(),
        country: CountryCodeSchema.nullable(),
        locale: z.string().nullable(),
        emailVerifiedAt: IsoDateTimeSchema.nullable(),
        phoneVerifiedAt: IsoDateTimeSchema.nullable(),
        createdAt: IsoDateTimeSchema,
        deletedAt: IsoDateTimeSchema.nullable(),
        restoreUntil: IsoDateTimeSchema.nullable(),
      })
      .strict(),

    /**
     * Security posture, never secrets: no password hash, no TOTP secret, no
     * public key, no recovery-code hash. What the subject is entitled to know
     * is *that* these exist and when they were set up.
     */
    security: z
      .object({
        passwordSetAt: IsoDateTimeSchema.nullable(),
        totpEnabledAt: IsoDateTimeSchema.nullable(),
        recoveryCodesRemaining: z.int().nonnegative(),
        passkeys: z.array(
          z
            .object({
              label: z.string(),
              deviceType: z.string(),
              backedUp: z.boolean(),
              createdAt: IsoDateTimeSchema,
              lastUsedAt: IsoDateTimeSchema.nullable(),
            })
            .strict(),
        ),
        socialIdentities: z.array(
          z
            .object({
              provider: z.string(),
              linkedAt: IsoDateTimeSchema,
              lastUsedAt: IsoDateTimeSchema.nullable(),
            })
            .strict(),
        ),
      })
      .strict(),

    devices: z.array(
      z
        .object({
          platform: ClientPlatformSchema.nullable(),
          userAgent: z.string().nullable(),
          firstSeenAt: IsoDateTimeSchema,
          lastSeenAt: IsoDateTimeSchema,
        })
        .strict(),
    ),

    sessions: z.array(
      z
        .object({
          createdAt: IsoDateTimeSchema,
          lastUsedAt: IsoDateTimeSchema,
          expiresAt: IsoDateTimeSchema,
          revokedAt: IsoDateTimeSchema.nullable(),
          revokedReason: z.string().nullable(),
        })
        .strict(),
    ),

    /**
     * What every other module holds, keyed by the module's own name.
     *
     * A record rather than a named field per module, because the module that
     * *builds* the export must not know which tables anyone else owns
     * (CLAUDE.md, Backend) — each one registers a contributor and hands back
     * its own section. Listing `costshare`, `dating` and twenty-five more here
     * would also put every future module's field names into a file that ships
     * to browsers before any of them exists.
     *
     * Each section is validated by the module that produced it — see
     * {@link NotificationExportSectionSchema} for the shape of the first one —
     * so "unvalidated here" is not "unvalidated".
     */
    modules: z.record(z.string(), z.unknown()),

    /**
     * Sections that could not be built, by module name.
     *
     * Present and usually empty. A subject-access response with a hole that
     * *says* it has a hole is answerable; one that silently omits a module is
     * a compliance failure nobody can detect from the file.
     */
    incompleteSections: z.array(z.string()),

    /** `AUTH-8`. Bounded — see `EXPORT_ACTIVITY_LIMIT`. */
    activity: z.array(
      z
        .object({
          at: IsoDateTimeSchema,
          action: z.string(),
          outcome: z.string(),
          platform: z.string().nullable(),
          location: z
            .object({
              country: CountryCodeSchema.nullable(),
              region: z.string().nullable(),
              city: z.string().nullable(),
            })
            .strict()
            .nullable(),
        })
        .strict(),
    ),

    dataRequests: z.array(DataRequestSchema),

    media: z.array(ExportMediaEntrySchema),
  })
  .strict();
export type DataExportManifest = z.infer<typeof DataExportManifestSchema>;

/**
 * The `profile` module's export section (`AUTH-6`).
 *
 * A contributed section rather than a field of the manifest for the same reason
 * the notification one is: `profiles`, `profile_field_values` and `user_badges`
 * belong to `modules/profile`, and the export builder lives in
 * `modules/identity`.
 *
 * **`fields` carries the answers, not the catalogue.** A subject exporting
 * their data wants what they said, keyed by the field key they said it under —
 * not thirty rows of options they never chose. The catalogue is public
 * (`GET /profile-fields`) and is not personal data.
 *
 * **A revoked badge is exported too.** It is a fact about the account that the
 * platform still holds, and an export that omitted it would be an incomplete
 * answer to "what do you have about me" — which is the whole obligation.
 */
export const ProfileExportSectionSchema = z
  .object({
    datingEnabled: z.boolean(),
    datingChangedAt: IsoDateTimeSchema.nullable(),
    displayName: z.string().nullable(),
    bio: z.string().nullable(),
    homeLocationId: z.string().nullable(),
    language: z.string().nullable(),
    completionPct: z.int().min(0).max(100),
    privacy: z.unknown(),
    spotifyConnectedAt: IsoDateTimeSchema.nullable(),
    fields: z.array(
      z
        .object({
          fieldKey: z.string(),
          value: z.unknown(),
          visibility: z.string(),
          updatedAt: IsoDateTimeSchema,
        })
        .strict(),
    ),
    badges: z.array(
      z
        .object({
          badgeKey: z.string(),
          status: z.string(),
          reason: z.string(),
          grantedAt: IsoDateTimeSchema,
          revokedAt: IsoDateTimeSchema.nullable(),
        })
        .strict(),
    ),
    /**
     * P70 · `GEO-3`. The Travel Mode destination, when there is one. Optional
     * so an export built before P70 still reads; every export since carries it.
     */
    travel: z
      .object({ locationId: z.string(), startedAt: IsoDateTimeSchema })
      .strict()
      .nullable()
      .optional(),
    /**
     * P87d · `PROF-6`. The recommendation links this account **sent**, and
     * what became of each.
     *
     * Only the ones it sent. A link somebody else minted about this person is
     * not a fact this person can point at — they were never told about it —
     * and listing it would disclose a third party's act to them. Erasure
     * removes all three roles; the export answers the one that is theirs.
     *
     * No token in any form: only the SHA-256 was ever stored, and a hash is
     * not something a subject-access request is asking for. Optional so an
     * export built before P87d still reads.
     */
    recommendations: z
      .array(
        z
          .object({
            subjectUserId: z.string(),
            createdAt: IsoDateTimeSchema,
            expiresAt: IsoDateTimeSchema,
            openedAt: IsoDateTimeSchema.nullable(),
            acceptedAt: IsoDateTimeSchema.nullable(),
            revokedAt: IsoDateTimeSchema.nullable(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict()
  .nullable();
export type ProfileExportSection = z.infer<typeof ProfileExportSectionSchema>;

/**
 * The `notification` module's export section (`AUTH-6`).
 *
 * Declared here rather than in `apps/api` because it is part of the export's
 * wire shape — a recipient's tooling reads it, and so does the admin console
 * that previews an export before it is released. The module that produces it
 * parses against this before returning, so the section in the document has been
 * validated by the only code that knows what it means.
 *
 * The delivery log is deliberately not part of it: those rows carry an address
 * hash and a provider message id and describe the platform's operational
 * history, and the half that is the subject's own — what they were sent — is
 * the inbox.
 */
export const NotificationExportSectionSchema = z
  .object({
    /**
     * One row per category, with a flag per channel — the shape
     * `notification_preferences` actually has, rather than a flattened
     * `(category, channel)` pair. An export that reshaped the data would be
     * harder to check against the settings screen the subject remembers.
     */
    preferences: z.array(
      z
        .object({
          category: z.string(),
          email: z.boolean(),
          sms: z.boolean(),
          push: z.boolean(),
          inbox: z.boolean(),
          marketingOptIn: z.boolean(),
          updatedAt: IsoDateTimeSchema,
        })
        .strict(),
    ),
    inbox: z.array(
      z
        .object({
          templateKey: z.string(),
          category: z.string(),
          title: z.string(),
          body: z.string(),
          createdAt: IsoDateTimeSchema,
          readAt: IsoDateTimeSchema.nullable(),
        })
        .strict(),
    ),
    /**
     * The phones registered for push (`NOT-1`, P34), **without their tokens**.
     *
     * The subject would recognise this list — it is the one their settings
     * screen shows — and `AUTH-8` puts "device history" in scope. The token is
     * withheld for the reason `RegisteredDeviceSchema` withholds it: an export
     * archive is downloaded, forwarded and kept, and a live push token inside
     * one is a credential in a file nobody is guarding. The fingerprint is what
     * makes a row identifiable without being usable.
     */
    devices: z.array(
      z
        .object({
          platform: z.string(),
          deviceName: z.string().nullable(),
          appVersion: z.string().nullable(),
          locale: z.string().nullable(),
          tokenFingerprint: z.string(),
          createdAt: IsoDateTimeSchema,
          lastSeenAt: IsoDateTimeSchema,
          disabledAt: IsoDateTimeSchema.nullable(),
          disabledReason: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type NotificationExportSection = z.infer<typeof NotificationExportSectionSchema>;

/**
 * How many activity rows an export carries.
 *
 * A ceiling rather than the whole partition: `user_audit_trail` is a high-write
 * time series with no retention set yet (PRD §12 question 16), and an account
 * five years old would otherwise turn one subject-access request into a
 * multi-gigabyte scan of Cassandra. Ten thousand rows is far more than any
 * person's real history and small enough to build in one job.
 */
export const EXPORT_ACTIVITY_LIMIT = 10_000;

/*
 * ---------------------------------------------------------------------------
 * Activity trail (`AUTH-8`)
 * ---------------------------------------------------------------------------
 */

/**
 * What a row of the activity trail records.
 *
 * A closed list rather than free text, because `/me/activity` renders each one
 * as a sentence in the user's language and a string invented at a call site
 * cannot be translated. Every entry is an event the account's owner would
 * recognise as something that happened *to their account* — which is why a
 * page view or a search is not here: this is `AUTH-8`'s audit trail, not
 * analytics (`ANA-1`, P89).
 */
export const ACTIVITY_ACTIONS = [
  'login',
  'login_failed',
  'login_mfa_challenged',
  'logout',
  'session_revoked',
  'device_added',
  'password_changed',
  'password_reset_requested',
  'email_verified',
  /*
   * `AUTH-3`, added by P30. Two rows rather than one, because the gap between
   * them is the interesting part of an account-takeover report: a request with
   * no matching confirmation is somebody who tried, and a confirmation is the
   * moment the recovery address moved. Neither row carries either address —
   * the trail is exportable under `AUTH-6`, and writing the old address into it
   * would outlive the erasure of the column it came from.
   */
  'email_change_requested',
  'email_changed',
  'phone_verified',
  'social_linked',
  'social_unlinked',
  'mfa_enabled',
  'mfa_disabled',
  'passkey_added',
  'passkey_removed',
  'recovery_codes_regenerated',
  'mode_changed',
  'account_deleted',
  'account_restored',
  'erasure_requested',
  'export_requested',
  'export_downloaded',
  /*
   * `AUTH-7`, added by P13.
   *
   * Every one of these is something an administrator did *to* this account, and
   * that is precisely why they belong in the account owner's own trail as well
   * as in `admin_audit`: the two logs answer different questions. `admin_audit`
   * answers "what has this operator been doing"; this one answers "what has
   * been done to me", which is the question a suspended user asks support and
   * the question a data-subject request has to be able to answer.
   *
   * The `detail` on these rows carries the operator's reason. It never carries
   * the operator's identity — `admin_audit` holds that, and a user's own
   * activity export is not the place to name a member of staff.
   */
  'account_suspended',
  'account_banned',
  'account_unbanned',
  'account_reinstated',
  'impersonation_started',
  'impersonation_ended',
  'role_changed',
] as const;
export const ActivityActionSchema = z.enum(ACTIVITY_ACTIONS);
export type ActivityAction = z.infer<typeof ActivityActionSchema>;

/** Whether the thing the row describes worked. */
export const ACTIVITY_OUTCOMES = ['success', 'failure'] as const;
export const ActivityOutcomeSchema = z.enum(ACTIVITY_OUTCOMES);
export type ActivityOutcome = z.infer<typeof ActivityOutcomeSchema>;

/**
 * Where an action came from, when there is a lawful basis to say so.
 *
 * Coarse by construction — country, region, city — because `AUTH-8` asks for
 * "location history" so a person can recognise a sign-in they did not make, and
 * a street address would serve no additional purpose while being far more to
 * lose.
 */
export const ActivityLocationSchema = z
  .object({
    country: CountryCodeSchema.nullable(),
    region: z.string().max(100).nullable(),
    city: z.string().max(100).nullable(),
  })
  .strict();
export type ActivityLocation = z.infer<typeof ActivityLocationSchema>;

/**
 * One row of `/me/activity`.
 *
 * The IP address is absent in every form, hashed included — the same rule
 * `SessionSummarySchema` states. `location` is the part of it a lawful basis
 * permits; `lawfulBasis` is false exactly when that basis was absent, which is
 * what makes "we did not record where you were" visible rather than a gap that
 * looks like a bug.
 */
export const ActivityEventSchema = z
  .object({
    id: IdSchema,
    at: IsoDateTimeSchema,
    action: ActivityActionSchema,
    outcome: ActivityOutcomeSchema,
    platform: ClientPlatformSchema.nullable(),
    /** A recognisable device name, not a fingerprint. */
    device: z.string().max(200).nullable(),
    location: ActivityLocationSchema.nullable(),
    lawfulBasis: z.boolean(),
  })
  .strict();
export type ActivityEvent = z.infer<typeof ActivityEventSchema>;

export const ActivityPageSchema = pageOf(ActivityEventSchema);
export type ActivityPage = z.infer<typeof ActivityPageSchema>;
