import { describe, expect, it } from 'vitest';

import { CONFIG_KEYS, configKey, parseConfigValue } from '../src/config-keys.js';
import { FEATURE_AUDIENCES } from '../src/feature-keys.js';
import { FLAG_PLATFORMS } from '../src/flags.js';
import {
  AppleUserPayloadSchema,
  AuthenticatedUserSchema,
  AuthTokensSchema,
  CAPTCHA_ACTIONS,
  CAPTCHA_PROVIDERS,
  CaptchaProviderSchema,
  ClientPlatformSchema,
  DeviceHintSchema,
  LinkedIdentitySchema,
  LoginRequestSchema,
  OAUTH_PROVIDERS,
  OauthProviderSchema,
  OTP_DENY_REASONS,
  OTP_PURPOSES,
  OtpChallengeResponseSchema,
  OtpCodeSchema,
  OtpPurposeSchema,
  PASSWORD_MAX_LENGTH,
  LOGIN_PASSWORD_MIN_LENGTH,
  PASSWORD_MIN_LENGTH_FLOOR,
  PasswordSchema,
  PhoneNumberSchema,
  PhoneOtpResendRequestSchema,
  REGISTRATION_DENY_REASONS,
  RegisterByPhoneRequestSchema,
  RegisterRequestSchema,
  RegistrationCountryRuleSchema,
  ResetPasswordRequestSchema,
  SessionSummarySchema,
  USER_STATUSES,
  USER_TYPES,
  UserStatusSchema,
} from '../src/identity.js';

const iso = '2026-09-07T12:00:00.000Z';
const uuid = '11111111-2222-4333-8444-555555555555';

describe('account vocabulary', () => {
  it('keeps the four PDD §5.2 statuses and rejects anything else', () => {
    expect(USER_STATUSES).toEqual(['active', 'suspended', 'banned', 'deleted']);
    for (const status of USER_STATUSES) expect(UserStatusSchema.parse(status)).toBe(status);
    expect(UserStatusSchema.safeParse('pending').success).toBe(false);
  });

  it('does not make verification a status — it is a separate timestamp', () => {
    // A suspended user who then verifies their address must stay suspended.
    expect(USER_STATUSES).not.toContain('unverified');
    expect(USER_STATUSES).not.toContain('verified');
  });

  it('reuses the plan-builder audiences rather than restating them', () => {
    expect(USER_TYPES).toBe(FEATURE_AUDIENCES);
  });

  it('reuses the flag platforms, so "iOS" means one thing platform-wide', () => {
    for (const platform of FLAG_PLATFORMS) {
      expect(ClientPlatformSchema.parse(platform)).toBe(platform);
    }
    expect(ClientPlatformSchema.safeParse('desktop').success).toBe(false);
  });
});

describe('password bounds', () => {
  it('floors a new password at ASVS 2.1.1 and caps the Argon2id input', () => {
    expect(PASSWORD_MIN_LENGTH_FLOOR).toBe(12);
    expect(PasswordSchema.safeParse('a'.repeat(PASSWORD_MIN_LENGTH_FLOOR)).success).toBe(true);
    expect(PasswordSchema.safeParse('a'.repeat(PASSWORD_MIN_LENGTH_FLOOR - 1)).success).toBe(false);
    expect(PasswordSchema.safeParse('a'.repeat(PASSWORD_MAX_LENGTH)).success).toBe(true);
    expect(PasswordSchema.safeParse('a'.repeat(PASSWORD_MAX_LENGTH + 1)).success).toBe(false);
  });

  it('lets the config minimum tighten the floor but never loosen it', () => {
    const definition = configKey('security.password_min_length');
    expect(definition?.default).toBeGreaterThanOrEqual(PASSWORD_MIN_LENGTH_FLOOR);
    expect(parseConfigValue('security.password_min_length', 16).success).toBe(true);
    expect(
      parseConfigValue('security.password_min_length', PASSWORD_MIN_LENGTH_FLOOR - 1).success,
    ).toBe(false);
  });
});

describe('the sign-in password', () => {
  it('accepts one set under an earlier, shorter policy (TASK-109a2)', () => {
    // Raising the floor for new passwords must not lock anybody out of the one
    // they already have: sign-in checks NIST's 8, not the policy floor.
    expect(LOGIN_PASSWORD_MIN_LENGTH).toBe(8);
    for (const length of [8, 11]) {
      expect(
        LoginRequestSchema.safeParse({ email: 'a@b.com', password: 'a'.repeat(length) }).success,
        String(length),
      ).toBe(true);
      expect(PasswordSchema.safeParse('a'.repeat(length)).success, String(length)).toBe(false);
    }
    expect(
      LoginRequestSchema.safeParse({ email: 'a@b.com', password: 'a'.repeat(7) }).success,
    ).toBe(false);
  });
});

describe('request schemas', () => {
  it('accepts a full registration and refuses an unknown field', () => {
    expect(
      RegisterRequestSchema.parse({
        email: 'someone@example.com',
        password: 'correct horse battery staple',
        displayName: 'Someone',
        country: 'US',
        device: { deviceId: 'install-1', platform: 'ios' },
      }).country,
    ).toBe('US');

    expect(
      RegisterRequestSchema.safeParse({
        email: 'someone@example.com',
        password: 'correct horse battery staple',
        isAdmin: true,
      }).success,
    ).toBe(false);
  });

  it('refuses a lower-case country code — the alpha-2 form is the contract', () => {
    const parsed = RegisterRequestSchema.safeParse({
      email: 'someone@example.com',
      password: 'correct horse battery staple',
      country: 'us',
    });
    expect(parsed.success).toBe(false);
  });

  it('bounds every free-text field so an oversized body is cheap to reject', () => {
    expect(
      LoginRequestSchema.safeParse({
        email: `${'a'.repeat(320)}@example.com`,
        password: 'correct horse battery staple',
      }).success,
    ).toBe(false);
    expect(DeviceHintSchema.safeParse({ deviceId: 'x'.repeat(201) }).success).toBe(false);
  });

  it('applies the same password bounds on reset as on registration', () => {
    expect(
      ResetPasswordRequestSchema.safeParse({ token: 't'.repeat(32), password: 'short' }).success,
    ).toBe(false);
    expect(
      ResetPasswordRequestSchema.safeParse({ token: 'short', password: 'a'.repeat(20) }).success,
    ).toBe(false);
  });
});

describe('response schemas', () => {
  it('answers with absolute expiry instants, not durations', () => {
    const tokens = AuthTokensSchema.parse({
      tokenType: 'Bearer',
      accessToken: 'header.payload.signature',
      accessTokenExpiresAt: iso,
      refreshToken: 'opaque',
      refreshTokenExpiresAt: iso,
      sessionId: uuid,
    });
    expect(tokens.accessTokenExpiresAt).toBe(iso);
    expect(AuthTokensSchema.safeParse({ ...tokens, expiresIn: 900 }).success).toBe(false);
  });

  it('never carries an IP, hashed or otherwise, in the device list', () => {
    const summary = SessionSummarySchema.parse({
      id: uuid,
      current: true,
      createdAt: iso,
      lastUsedAt: iso,
      expiresAt: iso,
      device: {
        id: uuid,
        platform: 'web',
        userAgent: 'Mozilla/5.0',
        firstSeenAt: iso,
        lastSeenAt: iso,
      },
    });
    const serialised = JSON.stringify(summary).toLowerCase();
    for (const forbidden of ['ip', 'address', 'city', 'country', 'location']) {
      expect(serialised).not.toContain(`"${forbidden}`);
    }
  });

  it('allows a session with no device — a client need not identify itself', () => {
    expect(
      SessionSummarySchema.safeParse({
        id: uuid,
        current: false,
        createdAt: iso,
        lastUsedAt: iso,
        expiresAt: iso,
        device: null,
      }).success,
    ).toBe(true);
  });
});

describe('registration availability (feature map §1)', () => {
  it('spells "everywhere" exactly one way', () => {
    expect(RegistrationCountryRuleSchema.parse({ mode: 'all', countries: [] }).mode).toBe('all');
    expect(RegistrationCountryRuleSchema.safeParse({ mode: 'any', countries: [] }).success).toBe(
      false,
    );
  });

  it('catalogues the four auth keys with defaults that let anyone register', () => {
    expect(configKey('auth.registration_enabled')?.default).toBe(true);
    expect(configKey('auth.registration_countries')?.default).toEqual({
      mode: 'all',
      countries: [],
    });
    expect(configKey('auth.registration_platforms')?.default).toEqual([...FLAG_PLATFORMS]);
    expect(configKey('auth.require_verified_email_for_login')?.default).toBe(false);
  });

  it('refuses an empty platform list — that is the enabled switch in disguise', () => {
    expect(parseConfigValue('auth.registration_platforms', []).success).toBe(false);
    expect(parseConfigValue('auth.registration_platforms', ['web']).success).toBe(true);
    expect(parseConfigValue('auth.registration_platforms', ['desktop']).success).toBe(false);
  });

  it('names one deny reason per rule and nothing finer', () => {
    expect(REGISTRATION_DENY_REASONS).toEqual(['disabled', 'country', 'platform']);
  });
});

describe('token lifetime keys', () => {
  it('caps every link and token TTL so "expiring" keeps meaning something', () => {
    expect(parseConfigValue('security.email_verification_ttl_hours', 24).success).toBe(true);
    expect(parseConfigValue('security.email_verification_ttl_hours', 169).success).toBe(false);
    expect(parseConfigValue('security.password_reset_ttl_minutes', 60).success).toBe(true);
    expect(parseConfigValue('security.password_reset_ttl_minutes', 1_441).success).toBe(false);
    expect(parseConfigValue('security.password_reset_ttl_minutes', 0).success).toBe(false);
  });

  it('gives a reset link a shorter life than a verification link', () => {
    const resetMinutes = configKey('security.password_reset_ttl_minutes')?.default as number;
    const verifyMinutes =
      (configKey('security.email_verification_ttl_hours')?.default as number) * 60;
    expect(resetMinutes).toBeLessThan(verifyMinutes);
  });

  // The count is the point of this test: it fails when a key is added without
  // the loop below being satisfied, which is what stops an unsourced or
  // defaultless identity setting reaching the catalogue. Four `auth.*` and two
  // `security.*` from P10; eight OTP keys plus `oauth.providers` from P11;
  // `auth.business_2fa`, `auth.passkeys_enabled` and `auth.webauthn` from P12;
  // `auth.otp_max_per_email_per_hour` from TASK-173 (a Meetup guest's email code).
  it('sources and defaults every key it adds', () => {
    const added = CONFIG_KEYS.filter(
      (definition) =>
        definition.key.startsWith('auth.') ||
        definition.key === 'oauth.providers' ||
        definition.key === 'security.email_verification_ttl_hours' ||
        definition.key === 'security.password_reset_ttl_minutes',
    );
    expect(added.length).toBe(19);
    for (const definition of added) {
      expect(definition.source.length).toBeGreaterThan(0);
      expect(definition.default).toBeDefined();
    }
  });
});

describe('phone numbers and one-time codes (AUTH-1 phone, AUTH-2)', () => {
  it('accepts E.164 and refuses everything that is not', () => {
    expect(PhoneNumberSchema.parse('+14155550123')).toBe('+14155550123');
    expect(PhoneNumberSchema.parse('  +447700900123  ')).toBe('+447700900123');
    for (const bad of ['14155550123', '+0155550123', '+', '+1415555012345678', '+1 415 555']) {
      expect(PhoneNumberSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('keeps the purpose closed, so a registration code cannot verify a phone', () => {
    expect(OTP_PURPOSES).toEqual(['register', 'verify_phone']);
    expect(OtpPurposeSchema.safeParse('login').success).toBe(false);
  });

  it('bounds the code by what auth.otp_length may be, not by its current value', () => {
    const bounds = configKey('auth.otp_length')?.schema;
    expect(bounds?.safeParse(4).success).toBe(true);
    expect(bounds?.safeParse(10).success).toBe(true);
    expect(bounds?.safeParse(3).success).toBe(false);
    expect(bounds?.safeParse(11).success).toBe(false);

    expect(OtpCodeSchema.safeParse('1234').success).toBe(true);
    expect(OtpCodeSchema.safeParse('1234567890').success).toBe(true);
    expect(OtpCodeSchema.safeParse('123').success).toBe(false);
    expect(OtpCodeSchema.safeParse('12345a').success).toBe(false);
  });

  it('never lets a challenge response carry the code', () => {
    const response = {
      challengeId: uuid,
      expiresAt: iso,
      attemptsRemaining: 5,
      resendsRemaining: 3,
      resendAvailableInSeconds: 60,
      channel: 'sms' as const,
      voiceAvailable: true,
    };
    expect(OtpChallengeResponseSchema.parse(response)).toEqual(response);
    // `.strict()` is what enforces it — an extra field is a refusal, not a pass-through.
    expect(OtpChallengeResponseSchema.safeParse({ ...response, code: '123456' }).success).toBe(
      false,
    );
  });

  it('requires a password when registering by phone', () => {
    const body = { challengeId: uuid, code: '123456', password: 'correct-horse-battery' };
    expect(RegisterByPhoneRequestSchema.parse(body).password).toBe(body.password);
    const { password: _password, ...withoutPassword } = body;
    expect(RegisterByPhoneRequestSchema.safeParse(withoutPassword).success).toBe(false);
  });

  it('defaults a resend to SMS, so voice is only ever a deliberate press', () => {
    expect(PhoneOtpResendRequestSchema.parse({ challengeId: uuid }).channel).toBe('sms');
    expect(PhoneOtpResendRequestSchema.parse({ challengeId: uuid, channel: 'voice' }).channel).toBe(
      'voice',
    );
  });

  it('names every OTP refusal a client has to render', () => {
    expect(OTP_DENY_REASONS).toEqual([
      'invalid',
      'expired',
      'attempts_exhausted',
      'resend_limit',
      'cooldown',
      'throttled',
      'unavailable',
    ]);
  });
});

describe('an account is an address or a number, never neither (AUTH-1)', () => {
  const base = {
    id: uuid,
    displayName: null,
    userType: 'consumer' as const,
    status: 'active' as const,
    emailVerified: false,
    phoneVerified: false,
    country: null,
    createdAt: iso,
  };

  it('serialises an email-only account', () => {
    const parsed = AuthenticatedUserSchema.parse({
      ...base,
      email: 'a@example.com',
      phone: null,
    });
    expect(parsed.phone).toBeNull();
  });

  it('serialises a phone-only account', () => {
    const parsed = AuthenticatedUserSchema.parse({
      ...base,
      email: null,
      phone: '+14155550123',
    });
    expect(parsed.email).toBeNull();
  });

  it('still refuses a malformed address or number', () => {
    expect(
      AuthenticatedUserSchema.safeParse({ ...base, email: 'not-an-email', phone: null }).success,
    ).toBe(false);
    expect(
      AuthenticatedUserSchema.safeParse({ ...base, email: null, phone: '4155550123' }).success,
    ).toBe(false);
  });
});

describe('social login (AUTH-1)', () => {
  it('offers exactly the three providers PRD AUTH-1 names', () => {
    expect(OAUTH_PROVIDERS).toEqual(['google', 'apple', 'facebook']);
    expect(OauthProviderSchema.safeParse('twitter').success).toBe(false);
  });

  it('ships every provider disabled with no client id', () => {
    const providers = configKey('oauth.providers')?.default as Record<
      string,
      { enabled: boolean; clientId: string }
    >;
    for (const provider of OAUTH_PROVIDERS) {
      expect(providers[provider]?.enabled).toBe(false);
      expect(providers[provider]?.clientId).toBe('');
    }
  });

  it('never accepts a client secret as a config value', () => {
    const withSecret = structuredClone(configKey('oauth.providers')?.default) as Record<
      string,
      Record<string, unknown>
    >;
    withSecret.google = { ...withSecret.google, clientSecret: 'shhh' };
    // `.strict()` on the provider object is what keeps a secret out of a table
    // an administrator can read (CLAUDE.md: secrets via env only).
    expect(parseConfigValue('oauth.providers', withSecret).success).toBe(false);
  });

  it('requires either an issuer to discover or explicit endpoints', () => {
    const providers = structuredClone(configKey('oauth.providers')?.default) as Record<
      string,
      Record<string, unknown>
    >;
    delete providers.google?.issuerUrl;
    expect(parseConfigValue('oauth.providers', providers).success).toBe(false);
  });

  it('describes Facebook by endpoint, because its discovery document has no token endpoint', () => {
    const providers = configKey('oauth.providers')?.default as Record<
      string,
      { issuerUrl?: string; endpoints?: { token: string } }
    >;
    expect(providers.facebook?.issuerUrl).toBeUndefined();
    expect(providers.facebook?.endpoints?.token).toContain('graph.facebook.com');
  });

  it('keeps the provider sub out of what a settings screen renders', () => {
    const row = {
      provider: 'google' as const,
      email: 'a@example.com',
      linkedAt: iso,
      lastUsedAt: null,
    };
    expect(LinkedIdentitySchema.parse(row)).toEqual(row);
    expect(LinkedIdentitySchema.safeParse({ ...row, subject: '1234' }).success).toBe(false);
  });

  it('accepts Apple’s first-login profile and nothing beyond it', () => {
    expect(
      AppleUserPayloadSchema.parse({
        name: { firstName: 'Ada' },
        email: 'ada@privaterelay.appleid.com',
      }),
    ).toEqual({ name: { firstName: 'Ada' }, email: 'ada@privaterelay.appleid.com' });
    expect(AppleUserPayloadSchema.safeParse({ sub: 'spoofed' }).success).toBe(false);
  });
});

describe('CAPTCHA (AUTH-4)', () => {
  it('treats "off" as a provider rather than a second switch', () => {
    expect(CAPTCHA_PROVIDERS[0]).toBe('none');
    expect(CaptchaProviderSchema.safeParse('none').success).toBe(true);
  });

  it('ships with no provider and the two actions the prompt names', () => {
    expect(configKey('security.captcha_provider')?.default).toBe('none');
    expect(configKey('security.captcha_required_on')?.default).toEqual([
      'registration',
      'otp_resend',
    ]);
  });

  it('lets an administrator demand one on every catalogued action, and no others', () => {
    expect(parseConfigValue('security.captcha_required_on', [...CAPTCHA_ACTIONS]).success).toBe(
      true,
    );
    expect(parseConfigValue('security.captcha_required_on', []).success).toBe(true);
    expect(parseConfigValue('security.captcha_required_on', ['checkout']).success).toBe(false);
  });
});

describe('displayNameRevealsPassword (owner 2026-11-21)', () => {
  it('refuses a name that is or contains the password, ignoring case and spaces', async () => {
    const { displayNameRevealsPassword } = await import('../src/identity.js');
    expect(displayNameRevealsPassword('Tr0ub4dor&3xyz', 'Tr0ub4dor&3xyz')).toBe(true);
    expect(displayNameRevealsPassword('  tr0ub4dor&3XYZ ', 'Tr0ub4dor&3xyz')).toBe(true);
    expect(displayNameRevealsPassword('Ann Tr0ub4dor&3xyz', 'Tr0ub4dor&3xyz')).toBe(true);
  });

  it('accepts a real name, no name, and a name the password merely contains', async () => {
    const { displayNameRevealsPassword } = await import('../src/identity.js');
    expect(displayNameRevealsPassword('Ann', 'Tr0ub4dor&3xyz')).toBe(false);
    expect(displayNameRevealsPassword(undefined, 'Tr0ub4dor&3xyz')).toBe(false);
    expect(displayNameRevealsPassword(null, 'Tr0ub4dor&3xyz')).toBe(false);
    expect(displayNameRevealsPassword('Ann', 'Ann-is-my-long-password')).toBe(false);
  });
});
