/**
 * TOTP enrolment, verification and replay (`AUTH-4`, RFC 6238).
 *
 * Three properties carry the feature and each is easy to lose in a refactor:
 *
 *  - **enrolment is two steps**, so an unconfirmed secret protects nothing;
 *  - **a code works exactly once**, because it is valid for a whole 30-second
 *    step and the digits somebody read over a shoulder still work inside it;
 *  - **drift is bounded**, so a phone thirty seconds out works and one five
 *    minutes out does not.
 *
 * The codes are produced by `otpauth` itself rather than hard-coded, which is
 * what makes this a test of *this* service's behaviour rather than of a vector
 * that would have to be regenerated whenever the parameters changed.
 *
 * `PiiCipher` is real — a fake would be asserting that encryption was called
 * rather than that the secret round-trips — over a key generated per file.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { Secret, TOTP } from 'otpauth';

import { PiiCipher } from '../../../src/modules/identity/crypto/pii-cipher.js';
import { UserTotp } from '../../../src/modules/identity/entities/user-totp.entity.js';
import {
  TOTP_ENROLMENT_TTL_MINUTES,
  TOTP_PARAMETERS,
} from '../../../src/modules/identity/identity.constants.js';
import { TotpService } from '../../../src/modules/identity/mfa/totp.service.js';
import { realKeyMaterial } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';

/**
 * The single-row slice of `Repository<UserTotp>` the service uses.
 *
 * The conditional `UPDATE … WHERE last_used_counter < :counter` is modelled
 * honestly, because it is the whole of the replay defence: a fake that always
 * updated would make the replay test pass for the wrong reason. What it cannot
 * model is two concurrent callers, which is why the integration suite exists.
 */
class FakeTotpRepository {
  row: UserTotp | null = null;

  create(values: Partial<UserTotp>): UserTotp {
    return Object.assign(new UserTotp(), values);
  }

  async save(row: UserTotp): Promise<UserTotp> {
    this.row = row;
    return row;
  }

  async findOne(): Promise<UserTotp | null> {
    return this.row;
  }

  async update(_where: unknown, values: Partial<UserTotp>): Promise<{ affected: number }> {
    if (this.row === null) return { affected: 0 };
    Object.assign(this.row, values);
    return { affected: 1 };
  }

  async delete(): Promise<{ affected: number }> {
    const had = this.row !== null;
    this.row = null;
    return { affected: had ? 1 : 0 };
  }

  createQueryBuilder() {
    let pending: Partial<UserTotp> = {};
    let counter = 0;
    const builder = {
      update: () => builder,
      set: (values: Partial<UserTotp>) => {
        pending = values;
        return builder;
      },
      where: (_clause: string, parameters: { counter: string }) => {
        counter = Number(parameters.counter);
        return builder;
      },
      execute: async (): Promise<{ affected: number }> => {
        const stored = this.row?.lastUsedCounter;
        if (this.row === null) return { affected: 0 };
        if (stored !== null && stored !== undefined && Number(stored) >= counter) {
          return { affected: 0 };
        }
        Object.assign(this.row, pending);
        return { affected: 1 };
      },
    };
    return builder;
  }
}

let cipher: PiiCipher;

beforeAll(async () => {
  const material = realKeyMaterial();
  await material.ready;
  cipher = new PiiCipher(material.keys);
});

const build = (): { service: TotpService; repository: FakeTotpRepository } => {
  const repository = new FakeTotpRepository();
  return { service: new TotpService(repository as never, cipher), repository };
};

/** A code the way an authenticator app would produce it, for a given instant. */
const codeFor = (secret: string, at: Date): string =>
  TOTP.generate({
    secret: Secret.fromBase32(secret),
    algorithm: TOTP_PARAMETERS.algorithm,
    digits: TOTP_PARAMETERS.digits,
    period: TOTP_PARAMETERS.period,
    timestamp: at.getTime(),
  });

describe('TotpService enrolment', () => {
  it('produces a scannable URI and a secret that is not yet a factor', async () => {
    const { service } = build();
    const enrolment = await service.begin(USER, 'someone@example.com', 'JEIGER');

    expect(enrolment.otpauthUri).toMatch(/^otpauth:\/\/totp\//u);
    expect(enrolment.otpauthUri).toContain('JEIGER');
    expect(enrolment.digits).toBe(TOTP_PARAMETERS.digits);
    expect(enrolment.period).toBe(TOTP_PARAMETERS.period);
    // 20 bytes of base32 is 32 characters — RFC 4226 §4 R6's recommendation.
    expect(enrolment.secret).toHaveLength(32);

    // Two steps: until a code is confirmed the account has no second factor,
    // because a secret nobody successfully scanned would lock its owner out.
    expect(await service.isEnabled(USER)).toBe(false);
    expect(await service.confirmedFor(USER)).toBeNull();
  });

  it('stores the secret encrypted, never in the clear', async () => {
    const { service, repository } = build();
    const enrolment = await service.begin(USER, 'someone@example.com', 'JEIGER');

    const stored = repository.row?.secretEncrypted;
    expect(stored).toBeInstanceOf(Buffer);
    expect(stored?.toString('utf8')).not.toContain(enrolment.secret);
    // And it round-trips under its own AAD, which is what verification needs.
    expect(cipher.decrypt('user_totp.secret', stored as Buffer)).toBe(enrolment.secret);
  });

  it('turns the factor on only once a code from the secret is confirmed', async () => {
    const { service } = build();
    const enrolment = await service.begin(USER, 'someone@example.com', 'JEIGER');

    expect(await service.confirm(USER, '000000')).toBe(false);
    expect(await service.isEnabled(USER)).toBe(false);

    expect(await service.confirm(USER, codeFor(enrolment.secret, new Date()))).toBe(true);
    expect(await service.isEnabled(USER)).toBe(true);
  });

  it('refuses to confirm an enrolment that was abandoned past its window', async () => {
    const { service } = build();
    const enrolment = await service.begin(USER, 'someone@example.com', 'JEIGER');

    const tooLate = new Date(Date.now() + (TOTP_ENROLMENT_TTL_MINUTES + 1) * 60 * 1000);
    expect(await service.confirm(USER, codeFor(enrolment.secret, tooLate), tooLate)).toBe(false);
    expect(await service.isEnabled(USER)).toBe(false);
  });
});

describe('TotpService verification', () => {
  const enrolled = async (): Promise<{ service: TotpService; secret: string }> => {
    const { service } = build();
    const enrolment = await service.begin(USER, 'someone@example.com', 'JEIGER');
    await service.confirm(USER, codeFor(enrolment.secret, new Date()));
    return { service, secret: enrolment.secret };
  };

  it('accepts a current code', async () => {
    const { service, secret } = await enrolled();
    // A step later than the confirmation, so the burn from `confirm` is not
    // what the assertion is standing on.
    const later = new Date(Date.now() + TOTP_PARAMETERS.period * 1000);
    expect(await service.verify(USER, codeFor(secret, later), later)).toBe(true);
  });

  it('refuses the same code twice — RFC 6238 §5.2', async () => {
    const { service, secret } = await enrolled();
    const at = new Date(Date.now() + TOTP_PARAMETERS.period * 1000);
    const code = codeFor(secret, at);

    expect(await service.verify(USER, code, at)).toBe(true);
    // Same code, same step: valid arithmetic, refused anyway. This is the
    // shoulder-surfing and the phished-code case.
    expect(await service.verify(USER, code, at)).toBe(false);
  });

  it('tolerates a clock one step out and refuses one ten steps out', async () => {
    const { service, secret } = await enrolled();
    const base = Date.now() + TOTP_PARAMETERS.period * 10_000;

    const drifted = new Date(base - TOTP_PARAMETERS.period * 1000);
    expect(await service.verify(USER, codeFor(secret, drifted), new Date(base))).toBe(true);

    const wayOut = new Date(base - TOTP_PARAMETERS.period * 10 * 1000);
    expect(await service.verify(USER, codeFor(secret, wayOut), new Date(base + 1000))).toBe(false);
  });

  it('refuses everything on an account with no confirmed secret', async () => {
    const { service } = build();
    const enrolment = await service.begin(USER, 'someone@example.com', 'JEIGER');
    // The secret exists; it has not been confirmed, so it is not a factor.
    expect(await service.verify(USER, codeFor(enrolment.secret, new Date()))).toBe(false);
  });

  it('removes the secret, and says whether there was one', async () => {
    const { service, secret } = await enrolled();
    expect(await service.remove(USER)).toBe(true);
    expect(await service.isEnabled(USER)).toBe(false);
    expect(await service.verify(USER, codeFor(secret, new Date()))).toBe(false);
    expect(await service.remove(USER)).toBe(false);
  });
});
