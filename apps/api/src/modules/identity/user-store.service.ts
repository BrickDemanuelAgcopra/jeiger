/**
 * Every read and write of the `users` row, in one place.
 *
 * This exists because the encryption is not optional and must not be
 * remembered. An address arrives as plaintext, is stored as a ciphertext plus a
 * blind index, and comes back as plaintext — and if any call site does two of
 * those three steps by hand it will eventually do them differently, producing a
 * row nobody can find or a lookup that never matches. So `findByEmail`,
 * `create` and `emailOf` are the only ways in, and `PiiCipher` and `BlindIndex`
 * are injected here and nowhere else in the module's business logic.
 *
 * The projection returned by reads deliberately does not include the ciphertext
 * columns. Decryption is an explicit call (`emailOf`) so that a response
 * carrying an address is a line of code someone wrote on purpose.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { AuthenticatedUser, UserType } from '@jeiger/contracts';
import { QueryFailedError, Repository, type EntityManager } from 'typeorm';

import { BlindIndex } from './crypto/blind-index.js';
import { PiiCipher } from './crypto/pii-cipher.js';
import { User } from './entities/user.entity.js';
import { EmailAlreadyRegisteredError } from './identity.types.js';

/** PostgreSQL's `unique_violation`. */
const UNIQUE_VIOLATION = '23505';

export interface NewUser {
  readonly email: string;
  readonly displayName: string | null;
  readonly country: string | null;
  readonly locale: string | null;
  readonly userType: UserType;
}

@Injectable()
export class UserStore {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly cipher: PiiCipher,
    private readonly blindIndex: BlindIndex,
  ) {}

  /**
   * Find an account by address — a single indexed equality on the blind index,
   * which is the entire reason that column exists.
   *
   * Rows in every state are returned, including a soft-deleted one: PRD
   * `AUTH-6` gives a 28-day restore window during which the row still exists,
   * and P12's restore path has to be able to find it. Whether an account may
   * *act* is a separate question, answered by its `status` at the point of
   * login — see `AccountNotUsableError`.
   */
  async findByEmail(email: string): Promise<User | null> {
    return this.users.findOne({
      where: { emailIndex: this.blindIndex.forEmail(email) },
    });
  }

  async findById(id: string): Promise<User | null> {
    return this.users.findOne({ where: { id } });
  }

  /**
   * Create an account.
   *
   * The unique index on `email_index` is the real check, not the `findByEmail`
   * a caller may have done first: two concurrent registrations both see no row
   * and both insert. Catching `23505` and answering
   * {@link EmailAlreadyRegisteredError} is what turns that race into the same
   * message the sequential case produces.
   */
  async create(input: NewUser, manager?: EntityManager): Promise<User> {
    const repository = manager?.getRepository(User) ?? this.users;

    const row = repository.create({
      emailEncrypted: this.cipher.encrypt('users.email', input.email),
      emailIndex: this.blindIndex.forEmail(input.email),
      displayName: input.displayName,
      country: input.country,
      locale: input.locale,
      userType: input.userType,
      status: 'active',
    });

    try {
      return await repository.save(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw new EmailAlreadyRegisteredError();
      throw error;
    }
  }

  /** The account's address, decrypted. The only place that happens. */
  emailOf(user: User): string {
    return this.cipher.decrypt('users.email', user.emailEncrypted);
  }

  /** Mark the address verified. Idempotent: a second click changes nothing. */
  async markEmailVerified(userId: string, manager?: EntityManager): Promise<void> {
    const repository = manager?.getRepository(User) ?? this.users;
    await repository.update({ id: userId }, { emailVerifiedAt: new Date() });
  }

  /**
   * The response shape every authenticated surface renders.
   *
   * Built here because it is the one place that may decrypt, and because a
   * `ClassSerializerInterceptor` on the entity would be a rule about what *not*
   * to expose — the wrong way round for a row holding two ciphertexts and a
   * blind index.
   */
  toAuthenticatedUser(user: User): AuthenticatedUser {
    return {
      id: user.id,
      email: this.emailOf(user),
      displayName: user.displayName,
      userType: user.userType,
      status: user.status,
      emailVerified: user.emailVerifiedAt !== null,
      phoneVerified: user.phoneVerifiedAt !== null,
      // The column is `text`; the contract narrows it to an alpha-2 code. The
      // narrowing is enforced on the way *in* — every writer validates against
      // `CountryCodeSchema` — so this is the one place it is asserted rather
      // than re-parsed, and `identity-routes.e2e.test.ts` checks the published
      // response still satisfies the schema.
      country: user.country as AuthenticatedUser['country'],
      createdAt: user.createdAt.toISOString(),
    };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code === UNIQUE_VIOLATION
  );
}
