/**
 * Second factors: TOTP, passkeys and recovery codes (`AUTH-4`).
 *
 * PRD `AUTH-4` is one sentence — "Optional 2FA for consumers; optional or
 * enforced for business accounts; passkeys/biometrics; CAPTCHA" — and feature
 * map §1 splits it into three rows ("Passkeys / biometric", "CAPTCHA",
 * "Two-factor authentication"). The CAPTCHA half shipped with P11 and lives in
 * `identity.ts`; everything else is here.
 *
 * **The one shape worth reading first is {@link LoginResultSchema}.** A login
 * that needs a second factor does not answer with tokens and a flag saying
 * "but ask for a code first" — it answers with a *challenge* and no tokens at
 * all. There is no access token, no refresh token and no `user_sessions` row
 * until the factor is proved, which is the difference between two-factor
 * authentication and a screen a client can skip.
 *
 * **No secret is defined here.** The TOTP secret appears in exactly one
 * response — the enrolment one, where the point is to show it to its owner —
 * and never again; the passkey public keys, the recovery-code hashes and the
 * WebAuthn relying-party configuration are server-side and stay in
 * `apps/api/src/modules/identity/mfa`.
 *
 * The WebAuthn payloads mirror the W3C JSON shapes
 * (`PublicKeyCredentialCreationOptionsJSON`, `RegistrationResponseJSON`, …) as
 * `@simplewebauthn/server@14` produces and consumes them. The two *options*
 * schemas are deliberately **loose**: they are server→client documents handed
 * straight to `navigator.credentials`, WebAuthn L3 keeps adding fields (`hints`,
 * `attestationFormats`), and a schema that stripped an unknown key would break
 * the browser call rather than catch a bug.
 */

import { z } from 'zod';
import { AuthSessionResponseSchema } from './identity.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabulary
 * ---------------------------------------------------------------------------
 */

/**
 * The kinds of second factor an account can hold.
 *
 * `recovery_code` is one of them rather than a side channel, because it is
 * accepted at exactly the same step as the other two and refusing to name it
 * would leave the login response unable to tell a client that the button
 * exists.
 */
export const MFA_FACTOR_TYPES = ['totp', 'passkey', 'recovery_code'] as const;
export const MfaFactorTypeSchema = z.enum(MFA_FACTOR_TYPES);
export type MfaFactorType = z.infer<typeof MfaFactorTypeSchema>;

/**
 * `auth.business_2fa` (`AUTH-4`: "optional or enforced for business accounts").
 *
 * Two values, not three: there is no "disabled". A platform that can forbid its
 * users from holding a second factor is not a setting anybody wants, and
 * `optional` already describes the consumer default the PRD names.
 */
export const TWO_FACTOR_POLICIES = ['optional', 'required'] as const;
export const TwoFactorPolicySchema = z.enum(TWO_FACTOR_POLICIES);
export type TwoFactorPolicy = z.infer<typeof TwoFactorPolicySchema>;

/**
 * Why a second-factor step was refused.
 *
 * Returned to the caller, for the reason `OTP_DENY_REASONS` is: the caller
 * already proved they hold a valid password (they have an `mfaToken`), and the
 * difference between "those digits are wrong", "the challenge expired" and "you
 * are out of attempts" decides whether the next action is to retype, to sign in
 * again, or to use a recovery code.
 *
 * - `invalid` — the code or the assertion did not verify.
 * - `expired` — the challenge is past its (short) lifetime.
 * - `attempts_exhausted` — too many wrong codes against one challenge.
 * - `challenge_unknown` — no such `mfaToken`, or it has already been spent.
 * - `not_enrolled` — the account holds no factor of that kind.
 * - `already_enrolled` — a second TOTP secret was requested while one is confirmed.
 * - `last_factor` — removing it would leave an account 2FA requires to have one.
 * - `unavailable` — passkeys are switched off for this brand.
 */
export const MFA_DENY_REASONS = [
  'invalid',
  'expired',
  'attempts_exhausted',
  'challenge_unknown',
  'not_enrolled',
  'already_enrolled',
  'last_factor',
  'unavailable',
] as const;
export const MfaDenyReasonSchema = z.enum(MFA_DENY_REASONS);
export type MfaDenyReason = z.infer<typeof MfaDenyReasonSchema>;

/*
 * ---------------------------------------------------------------------------
 * TOTP — RFC 6238
 * ---------------------------------------------------------------------------
 */

/**
 * A TOTP code. Digits only, bounded by what `auth`'s catalogue can configure.
 *
 * Shaped like `OtpCodeSchema` and separate from it on purpose: an SMS code and
 * an authenticator code are produced by different things and one day one of
 * them will change length without the other.
 */
export const TotpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6,8}$/u, 'Expected a 6- to 8-digit authenticator code');

/**
 * What starting a TOTP enrolment answers with.
 *
 * **This is the only response in JEIGER that carries a shared secret**, and it
 * carries it because the entire enrolment is "show the user this secret once".
 * It is not stored anywhere the user can fetch it again: a lost authenticator
 * is a re-enrolment, not a re-display.
 *
 * `otpauthUri` is the `otpauth://totp/…` string every authenticator app scans;
 * `secret` is the same key in base32 for the "enter it manually" path. Both are
 * present because a desktop browser cannot show a QR code to the phone holding
 * the app, and a user typing 32 characters is the fallback that makes enrolment
 * work at all.
 *
 * `expiresAt` is real: an enrolment that is started and abandoned must not
 * leave an unconfirmed secret on the account forever.
 */
export const TotpEnrolmentResponseSchema = z
  .object({
    secret: z.string().min(16).max(128),
    otpauthUri: z.string().min(1).max(2_048),
    /** What the authenticator app shows as the account label. */
    label: z.string().min(1).max(320),
    issuer: z.string().min(1).max(100),
    digits: z.int().min(6).max(8),
    /** Seconds per step. RFC 6238's default is 30. */
    period: z.int().positive(),
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type TotpEnrolmentResponse = z.infer<typeof TotpEnrolmentResponseSchema>;

export const TotpConfirmRequestSchema = z.object({ code: TotpCodeSchema }).strict();
export type TotpConfirmRequest = z.infer<typeof TotpConfirmRequestSchema>;

/*
 * ---------------------------------------------------------------------------
 * Recovery codes
 * ---------------------------------------------------------------------------
 */

/**
 * A recovery code as it is shown: five groups of five base32 characters.
 *
 * Grouped because these are read off a printed sheet by a person who has just
 * lost their phone, and because the groups are what make a transcription error
 * visible. The server strips the dashes and upper-cases before comparing, so a
 * user may type it either way.
 */
export const RecoveryCodeSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9]{5}(?:-?[A-Za-z0-9]{5}){4}$/u,
    'Expected a recovery code such as 4H7KP-Q2M9X-…',
  );

/**
 * The full set, handed over once.
 *
 * Only ever returned by the two calls that *create* the set — confirming a
 * first factor, and deliberately regenerating. There is no "show me my codes"
 * route: only the hashes are stored, so there is nothing to show.
 */
export const RecoveryCodesResponseSchema = z
  .object({
    codes: z.array(RecoveryCodeSchema).min(1).max(20),
    generatedAt: IsoDateTimeSchema,
  })
  .strict();
export type RecoveryCodesResponse = z.infer<typeof RecoveryCodesResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * WebAuthn — passkeys and platform biometrics
 * ---------------------------------------------------------------------------
 */

/** Base64url as every WebAuthn field is encoded on the wire. */
const Base64UrlSchema = z.string().min(1).max(8_192);

/**
 * `PublicKeyCredentialCreationOptionsJSON`, loosely.
 *
 * See the file header: this document is handed to `navigator.credentials
 * .create()` unmodified, so unknown keys pass through rather than being
 * stripped. The named fields are the ones a client is entitled to rely on.
 */
export const WebAuthnRegistrationOptionsSchema = z.looseObject({
  rp: z.looseObject({ id: z.string().optional(), name: z.string() }),
  user: z.looseObject({ id: z.string(), name: z.string(), displayName: z.string() }),
  challenge: Base64UrlSchema,
  pubKeyCredParams: z.array(z.looseObject({ alg: z.number(), type: z.string() })),
  timeout: z.number().optional(),
  excludeCredentials: z.array(z.looseObject({ id: z.string(), type: z.string() })).optional(),
  authenticatorSelection: z.looseObject({}).optional(),
  attestation: z.string().optional(),
});
export type WebAuthnRegistrationOptions = z.infer<typeof WebAuthnRegistrationOptionsSchema>;

/** `PublicKeyCredentialRequestOptionsJSON`, loosely, for the same reason. */
export const WebAuthnAuthenticationOptionsSchema = z.looseObject({
  challenge: Base64UrlSchema,
  timeout: z.number().optional(),
  rpId: z.string().optional(),
  allowCredentials: z.array(z.looseObject({ id: z.string(), type: z.string() })).optional(),
  userVerification: z.string().optional(),
});
export type WebAuthnAuthenticationOptions = z.infer<typeof WebAuthnAuthenticationOptionsSchema>;

/**
 * `RegistrationResponseJSON` — what the browser hands back after `create()`.
 *
 * The inner `response` is loose because user agents populate a growing set of
 * convenience fields (`publicKey`, `publicKeyAlgorithm`, `authenticatorData`)
 * that the server does not need and must not reject; the outer object is
 * strict, because every field there is one the verification depends on.
 */
export const WebAuthnRegistrationResponseSchema = z
  .object({
    id: Base64UrlSchema,
    rawId: Base64UrlSchema,
    response: z.looseObject({
      clientDataJSON: Base64UrlSchema,
      attestationObject: Base64UrlSchema,
      transports: z.array(z.string().max(32)).max(8).optional(),
    }),
    authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
    clientExtensionResults: z.looseObject({}),
    type: z.literal('public-key'),
  })
  .strict();
export type WebAuthnRegistrationResponse = z.infer<typeof WebAuthnRegistrationResponseSchema>;

/** `AuthenticationResponseJSON` — what the browser hands back after `get()`. */
export const WebAuthnAuthenticationResponseSchema = z
  .object({
    id: Base64UrlSchema,
    rawId: Base64UrlSchema,
    response: z.looseObject({
      clientDataJSON: Base64UrlSchema,
      authenticatorData: Base64UrlSchema,
      signature: Base64UrlSchema,
      userHandle: Base64UrlSchema.optional(),
    }),
    authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
    clientExtensionResults: z.looseObject({}),
    type: z.literal('public-key'),
  })
  .strict();
export type WebAuthnAuthenticationResponse = z.infer<typeof WebAuthnAuthenticationResponseSchema>;

/**
 * One row of the "your passkeys" list.
 *
 * `deviceType` and `backedUp` are the **biometric-fallback semantics** made
 * visible. A `single_device` credential lives in one authenticator's secure
 * element and dies with it — a fingerprint on a laptop that is dropped in a
 * river; a `multi_device` credential that is `backedUp` has been synced to the
 * platform's keychain and survives the hardware. The user needs to see the
 * difference before they delete their password, and the server enforces it:
 * see `MFA_DENY_REASONS.last_factor`.
 *
 * The credential id is **not** here. It is a stable per-site identifier the
 * settings screen has no use for; `id` is JEIGER's own row id.
 */
export const PasskeySummarySchema = z
  .object({
    id: IdSchema,
    label: z.string().min(1).max(100),
    deviceType: z.enum(['single_device', 'multi_device']),
    /** True when the platform has synced it beyond the device that made it. */
    backedUp: z.boolean(),
    /** `platform` is a built-in biometric sensor; `cross-platform` is a security key. */
    attachment: z.enum(['platform', 'cross-platform']).nullable(),
    transports: z.array(z.string().max(32)).max(8),
    createdAt: IsoDateTimeSchema,
    lastUsedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type PasskeySummary = z.infer<typeof PasskeySummarySchema>;

/** Registering a passkey: the challenge it answers, plus a name for the list. */
export const PasskeyRegistrationRequestSchema = z
  .object({
    challengeId: IdSchema,
    label: z.string().min(1).max(100).optional(),
    response: WebAuthnRegistrationResponseSchema,
  })
  .strict();
export type PasskeyRegistrationRequest = z.infer<typeof PasskeyRegistrationRequestSchema>;

/** A challenge handed out, and how long the browser has to answer it. */
export const WebAuthnChallengeResponseSchema = z
  .object({
    challengeId: IdSchema,
    expiresAt: IsoDateTimeSchema,
  })
  .strict();

export const PasskeyRegistrationOptionsResponseSchema = WebAuthnChallengeResponseSchema.extend({
  options: WebAuthnRegistrationOptionsSchema,
}).strict();
export type PasskeyRegistrationOptionsResponse = z.infer<
  typeof PasskeyRegistrationOptionsResponseSchema
>;

export const PasskeyAuthenticationOptionsResponseSchema = WebAuthnChallengeResponseSchema.extend({
  options: WebAuthnAuthenticationOptionsSchema,
}).strict();
export type PasskeyAuthenticationOptionsResponse = z.infer<
  typeof PasskeyAuthenticationOptionsResponseSchema
>;

/*
 * ---------------------------------------------------------------------------
 * Status, and the login step-up
 * ---------------------------------------------------------------------------
 */

/** What `GET /me/mfa` renders: what is enrolled, and whether it may be removed. */
export const MfaStatusResponseSchema = z
  .object({
    totpEnabled: z.boolean(),
    passkeys: z.array(PasskeySummarySchema),
    /** Unused codes left. Zero is a legitimate — and alarming — answer. */
    recoveryCodesRemaining: z.int().nonnegative(),
    /** `auth.business_2fa` resolved for this account. */
    policy: TwoFactorPolicySchema,
    /**
     * True when the policy demands a factor this account does not yet hold.
     * The client uses it to show the "set this up" prompt, not to enforce
     * anything — enforcement is the login response.
     */
    setupRequired: z.boolean(),
    /** Whether this brand offers passkeys at all (`auth.passkeys_enabled`). */
    passkeysAvailable: z.boolean(),
  })
  .strict();
export type MfaStatusResponse = z.infer<typeof MfaStatusResponseSchema>;

/**
 * A login that stopped one step short.
 *
 * `mfaToken` is an opaque, single-use, short-lived handle to the *pending*
 * login held server-side. It is not a token in the JWT sense and grants
 * nothing: presenting it without a valid factor produces another refusal, and
 * it dies on first use either way.
 *
 * `methods` is what the account can actually answer with, so a client that has
 * lost the phone knows the recovery-code field exists. It never says which
 * *passkeys* — that would name the user's devices to whoever holds the
 * password.
 */
export const MfaChallengeResponseSchema = z
  .object({
    /** Literal `true`, so the union below discriminates without inspecting `tokens`. */
    mfaRequired: z.literal(true),
    mfaToken: z.string().min(20).max(500),
    expiresAt: IsoDateTimeSchema,
    methods: z.array(MfaFactorTypeSchema).min(1),
    attemptsRemaining: z.int().nonnegative(),
  })
  .strict();
export type MfaChallengeResponse = z.infer<typeof MfaChallengeResponseSchema>;

/**
 * What `POST /auth/login` answers: a session, or a challenge.
 *
 * Both members are `.strict()` and only one carries `mfaRequired`, so the union
 * is unambiguous in both directions — a client discriminates on that field and
 * a server cannot accidentally emit something that satisfies both.
 */
export const LoginResultSchema = z.union([AuthSessionResponseSchema, MfaChallengeResponseSchema]);
export type LoginResult = z.infer<typeof LoginResultSchema>;

/** Answering a challenge with a typed code — TOTP or recovery. */
export const MfaVerifyRequestSchema = z
  .object({
    mfaToken: z.string().min(20).max(500),
    method: z.enum(['totp', 'recovery_code']),
    /**
     * The code. Validated loosely here and precisely against `method` by the
     * server, because a schema that branched on a sibling field would make the
     * published OpenAPI say something a generated client cannot express.
     */
    code: z.string().trim().min(4).max(64),
  })
  .strict();
export type MfaVerifyRequest = z.infer<typeof MfaVerifyRequestSchema>;

/** Answering a challenge with a passkey. */
export const MfaPasskeyVerifyRequestSchema = z
  .object({
    mfaToken: z.string().min(20).max(500),
    challengeId: IdSchema,
    response: WebAuthnAuthenticationResponseSchema,
  })
  .strict();
export type MfaPasskeyVerifyRequest = z.infer<typeof MfaPasskeyVerifyRequestSchema>;

/**
 * Signing in with a passkey alone, no password.
 *
 * The discoverable-credential flow: the browser picks the credential, so the
 * request that starts it names no account at all — which is the point. An
 * endpoint that took an address here would answer differently for an address
 * that has a passkey, and become the account-existence oracle `/auth/login`
 * spends two Argon2 hashes avoiding.
 */
export const PasskeyLoginVerifyRequestSchema = z
  .object({
    challengeId: IdSchema,
    response: WebAuthnAuthenticationResponseSchema,
  })
  .strict();
export type PasskeyLoginVerifyRequest = z.infer<typeof PasskeyLoginVerifyRequestSchema>;
