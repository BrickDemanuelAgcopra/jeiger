/**
 * Push device registration — the wire shape `NOT-1`'s push channel was missing.
 *
 * P09 shipped the push channel complete except for its transport: 41 catalogued
 * templates name `push`, the queue and the processor are real, and
 * `providers/push.adapter.ts` reported itself unconfigured because "device
 * tokens are registered by `apps/mobile`, which does not exist yet, so every
 * push would have zero recipients". This is the contract the phone and the
 * dispatcher now agree on.
 *
 * ## A push token is a delivery address, not a session
 *
 * It is deliberately **not** part of `identity`'s `user_devices`, which is the
 * PDD §15 session device binding — a `device_hash`, a hashed IP and the
 * refresh-token family bound to them. The two answer different questions ("is
 * this the browser the session was issued to?" versus "where does a
 * notification go?"), they change at different times (a session device is
 * written at login; a push token rotates whenever the OS decides), and they are
 * owned by different modules. So this shape lives with the other per-recipient
 * notification rows.
 *
 * ## Why the token is sent back to a client only as a fingerprint
 *
 * `GET /me/devices` answers with {@link RegisteredDeviceSchema}, which has no
 * `token` field. A settings screen needs to show *which devices receive
 * notifications* and let one be removed; it never needs the token itself, and a
 * response carrying it would put every one of an account's live push tokens in
 * the logs of any proxy between the API and the phone. `tokenFingerprint` — the
 * first bytes of the token's SHA-256, as hex — is enough for a client to
 * recognise the device it is itself running on.
 */

import { z } from 'zod';
import type { ClientPlatform } from './identity.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/**
 * The platforms a push token can come from.
 *
 * A **subset** of `ClientPlatform` rather than a new enum, `satisfies`-checked
 * so the two cannot drift: a flag targeted at iOS and a device registered from
 * iOS have to mean the same thing. `web` is excluded because JEIGER has no Web
 * Push transport — the web app's real-time channel is `/ws/notifications`, and
 * accepting a `web` registration would create rows nothing can ever deliver to.
 * The same `satisfies` arrangement `TWO_PARTY_SCHEMES` uses.
 */
export const PUSH_PLATFORMS = ['ios', 'android'] as const satisfies readonly ClientPlatform[];
export const PushPlatformSchema = z.enum(PUSH_PLATFORMS);
export type PushPlatform = z.infer<typeof PushPlatformSchema>;

/**
 * The upper bound on a device token's length.
 *
 * An APNs token is 64 hex characters and an FCM registration token is around
 * 160, but Google has changed that length before and documents no maximum. So
 * this is a sanity bound against a client posting a megabyte into a column, not
 * a format check — a regex asserting today's shape would reject tomorrow's
 * perfectly valid token and the failure would look like a broken phone.
 */
export const DEVICE_TOKEN_MAX_LENGTH = 4_096;

/**
 * `POST /me/devices` — what a phone sends after the OS hands it a token.
 *
 * Idempotent by `token`: the app registers on every cold start (a token can be
 * rotated by the OS while the app was closed, and a registration that only
 * happened once would go stale silently), so a repeat must update the row's
 * `lastSeenAt` rather than create a second one or fail.
 *
 * `deviceName` is for the human reading a settings list — "Pixel 8", "iPhone".
 * It is whatever the device reports and is never matched on, so it is bounded
 * and otherwise unvalidated.
 */
export const DeviceRegistrationSchema = z
  .object({
    token: z.string().min(1).max(DEVICE_TOKEN_MAX_LENGTH),
    platform: PushPlatformSchema,
    /** What a settings screen calls this device. */
    deviceName: z.string().min(1).max(120).optional(),
    /** The app build that registered, so a bad release is identifiable. */
    appVersion: z.string().min(1).max(40).optional(),
    /**
     * BCP-47. The dispatcher already localises by the recipient's locale; a
     * device that reports its own is how a push lands in the language of the
     * phone rather than the language of the account.
     */
    locale: z.string().min(2).max(35).optional(),
  })
  .strict();
export type DeviceRegistration = z.infer<typeof DeviceRegistrationSchema>;

/**
 * Why a device stopped receiving.
 *
 * A closed list because a settings screen renders each one as a sentence, and
 * because these are the only two answers a provider actually gives:
 *
 * - `unregistered` — FCM `UNREGISTERED` or APNs `410 Gone`/`BadDeviceToken`.
 *   The app was uninstalled, or the OS rotated the token and this is the old
 *   one. Normal, and the reason pruning has to be automatic.
 * - `removed_by_user` — somebody signed this device out from the settings
 *   screen. Kept as a row so the removal is visible in an `AUTH-6` export.
 */
export const DEVICE_DISABLED_REASONS = ['unregistered', 'removed_by_user'] as const;
export const DeviceDisabledReasonSchema = z.enum(DEVICE_DISABLED_REASONS);
export type DeviceDisabledReason = z.infer<typeof DeviceDisabledReasonSchema>;

/**
 * One registered device, as a settings screen sees it.
 *
 * No `token`, for the reason the header gives. `disabledAt` is present and
 * usually null: a token the provider rejected as unregistered is *kept* and
 * marked, not deleted, so "why did this phone stop getting notifications?" has
 * an answer — and so a reinstall that produces the same token re-activates one
 * row instead of racing against a unique index.
 */
export const RegisteredDeviceSchema = z
  .object({
    id: IdSchema,
    platform: PushPlatformSchema,
    deviceName: z.string().nullable(),
    appVersion: z.string().nullable(),
    locale: z.string().nullable(),
    /** The leading bytes of SHA-256(token), as hex. Recognisable, not usable. */
    tokenFingerprint: z.string(),
    createdAt: IsoDateTimeSchema,
    lastSeenAt: IsoDateTimeSchema,
    disabledAt: IsoDateTimeSchema.nullable(),
    disabledReason: DeviceDisabledReasonSchema.nullable(),
  })
  .strict();
export type RegisteredDevice = z.infer<typeof RegisteredDeviceSchema>;

/** `GET /me/devices`. Not paginated: an account has a handful of phones. */
export const RegisteredDevicesSchema = z
  .object({ devices: z.array(RegisteredDeviceSchema) })
  .strict();
export type RegisteredDevices = z.infer<typeof RegisteredDevicesSchema>;

/**
 * How many hex characters of the token digest a fingerprint carries.
 *
 * Twelve — six bytes. Long enough that two of an account's own devices will not
 * collide, short enough that it is obviously not a credential and cannot be
 * mistaken for one. Exported so the API and the app derive it identically;
 * a client that computed a different length would never match its own row.
 */
export const DEVICE_FINGERPRINT_LENGTH = 12;
