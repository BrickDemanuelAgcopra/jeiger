import { describe, expect, it } from 'vitest';

import { CONFIG_KEYS, configKey, parseConfigValue } from '../src/config-keys.js';
import { FEATURE_AUDIENCES } from '../src/feature-keys.js';
import { FLAG_PLATFORMS } from '../src/flags.js';
import {
  AuthTokensSchema,
  ClientPlatformSchema,
  DeviceHintSchema,
  LoginRequestSchema,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH_FLOOR,
  PasswordSchema,
  REGISTRATION_DENY_REASONS,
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
  it('floors at the NIST minimum and caps the Argon2id input', () => {
    expect(PASSWORD_MIN_LENGTH_FLOOR).toBe(8);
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

  it('sources and defaults every key it adds', () => {
    const added = CONFIG_KEYS.filter(
      (definition) =>
        definition.key.startsWith('auth.') ||
        definition.key === 'security.email_verification_ttl_hours' ||
        definition.key === 'security.password_reset_ttl_minutes',
    );
    expect(added.length).toBe(6);
    for (const definition of added) {
      expect(definition.source.length).toBeGreaterThan(0);
      expect(definition.default).toBeDefined();
    }
  });
});
