import { describe, expect, it } from 'vitest';

import {
  DEVICE_DISABLED_REASONS,
  DEVICE_FINGERPRINT_LENGTH,
  DEVICE_TOKEN_MAX_LENGTH,
  DeviceRegistrationSchema,
  PUSH_PLATFORMS,
  PushPlatformSchema,
  RegisteredDeviceSchema,
  RegisteredDevicesSchema,
} from '../src/devices.js';
import { FLAG_PLATFORMS } from '../src/flags.js';

describe('PUSH_PLATFORMS', () => {
  it('is the two platforms with a push transport', () => {
    expect([...PUSH_PLATFORMS]).toEqual(['ios', 'android']);
  });

  it('is a subset of the client platforms, so the two vocabularies cannot drift', () => {
    for (const platform of PUSH_PLATFORMS) {
      expect(FLAG_PLATFORMS).toContain(platform);
    }
  });

  it('refuses web, which has no push transport', () => {
    expect(PushPlatformSchema.safeParse('web').success).toBe(false);
  });
});

describe('DeviceRegistrationSchema', () => {
  const minimal = { token: 'f'.repeat(64), platform: 'ios' } as const;

  it('accepts a token and a platform and nothing else', () => {
    expect(DeviceRegistrationSchema.parse(minimal)).toEqual(minimal);
  });

  it('accepts the optional descriptive fields', () => {
    const parsed = DeviceRegistrationSchema.parse({
      ...minimal,
      deviceName: 'Pixel 8',
      appVersion: '1.4.2',
      locale: 'es-MX',
    });
    expect(parsed.deviceName).toBe('Pixel 8');
    expect(parsed.locale).toBe('es-MX');
  });

  it('is strict, so a client that invented a field finds out', () => {
    expect(DeviceRegistrationSchema.safeParse({ ...minimal, expoToken: 'x' }).success).toBe(false);
  });

  it('refuses an empty token', () => {
    expect(DeviceRegistrationSchema.safeParse({ ...minimal, token: '' }).success).toBe(false);
  });

  it('bounds the token rather than asserting a format', () => {
    // 160 characters is an FCM registration token; 64 hex is APNs. Both pass,
    // because the schema is a sanity bound and not a shape check.
    expect(DeviceRegistrationSchema.safeParse({ ...minimal, token: 'a'.repeat(160) }).success).toBe(
      true,
    );
    expect(
      DeviceRegistrationSchema.safeParse({
        ...minimal,
        token: 'a'.repeat(DEVICE_TOKEN_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });
});

describe('RegisteredDeviceSchema', () => {
  const device = {
    id: '3f25a1c0-0000-4000-8000-000000000001',
    platform: 'android',
    deviceName: 'Pixel 8',
    appVersion: '1.4.2',
    locale: 'en-GB',
    tokenFingerprint: 'a1b2c3d4e5f6',
    createdAt: '2026-09-12T10:00:00.000Z',
    lastSeenAt: '2026-09-12T11:00:00.000Z',
    disabledAt: null,
    disabledReason: null,
  } as const;

  it('round-trips a live device', () => {
    expect(RegisteredDeviceSchema.parse(device)).toEqual(device);
    expect(RegisteredDevicesSchema.parse({ devices: [device] }).devices).toHaveLength(1);
  });

  it('never carries the token — the whole point of the fingerprint', () => {
    expect(RegisteredDeviceSchema.safeParse({ ...device, token: 'f'.repeat(64) }).success).toBe(
      false,
    );
    expect(Object.keys(RegisteredDeviceSchema.shape)).not.toContain('token');
  });

  it('carries a disabled device with its reason', () => {
    const parsed = RegisteredDeviceSchema.parse({
      ...device,
      disabledAt: '2026-09-12T12:00:00.000Z',
      disabledReason: 'unregistered',
    });
    expect(parsed.disabledReason).toBe('unregistered');
  });
});

describe('the shared derivations', () => {
  it('fixes the fingerprint length so the API and the app agree', () => {
    expect(DEVICE_FINGERPRINT_LENGTH).toBe(12);
    expect(DEVICE_FINGERPRINT_LENGTH % 2).toBe(0);
  });

  it('names the only two ways a device stops receiving', () => {
    expect([...DEVICE_DISABLED_REASONS]).toEqual(['unregistered', 'removed_by_user']);
  });
});
