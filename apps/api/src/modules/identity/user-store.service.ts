/**
 * Every read and write of the `users` row, in one place.
 *
 * This exists because the encryption is not optional and must not be
 * remembered. An address or a number arrives as plaintext, is stored as a
 * ciphertext plus a blind index, and comes back as plaintext — and if any call
 * site does two of those three steps by hand it will eventually do them
 * differently, producing a row nobody can find or a lookup that never matches.
 * So `findByEmail`, `findByPhone`, `create` and the two `*Of` accessors are the
 * only ways in, and `PiiCipher` and `BlindIndex` are injected here and nowhere
 * else in the module's business logic.
 *
 * The projection returned by reads deliberately does not include the ciphertext
 * columns. Decryption is an explicit call (`emailOf`, `phoneOf`) so that a
 * response carrying an identifier is a line of code someone wrote on purpose.
 *
 * **An account holds an address, a number, or both — never neither.** P11 made
 * both pairs nullable so `AUTH-1`'s "register via email **or** phone" can be
 * true, and `users_identifier_check` in the database is what keeps the "never
 * neither" half honest. {@link NewUser} says the same thing in the type system,
 * so a caller cannot even express the row the CHECK would reject.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { AuthenticatedUser, UserType } from '@jeiger/contracts';
import { QueryFailedError, Repository, type EntityManager } from 'typeorm';

import { BlindIndex } from './crypto/blind-index.js';
import { PiiCipher } from './crypto/pii-cipher.js';
import { User } from './entities/user.entity.js';
import { EmailAlreadyRegisteredError, PhoneAlreadyRegisteredError } from './identity.types.js';

/** PostgreSQL's `unique_violation`. */
const UNIQUE_VIOLATION = '23505';

/** The rest of a new account, whichever identifier it was created with. */
interface NewUserBase {
  readonly displayName: string | null;
  readonly country: string | null;
  readonly locale: string | null;
  readonly userType: UserType;
  /**
   * Set when the identifier is already proven — a phone confirmed by an OTP, an
   * address a provider asserted as verified. The email path leaves both unset
   * and sends a link.
   */
  readonly emailVerified?: boolean;
  readonly phoneVerified?: boolean;
  /**
   * TASK-107b · the brand the account signs up on (`RequestContext.brand`);
   * absent or `null` is the core. Written here once and never again.
   */
  readonly homeBrandId?: string | null | undefined;
}

/**
 * A new account, as a union rather than two optional fields.
 *
 * `{ email }`, `{ phone }` or both — and never `{}`. The union is what makes
 * "an account has at least one identifier" a compile error rather than a
 * runtime CHECK violation with a stack trace in a controller.
 */
export type NewUser = NewUserBase &
  (
    | { readonly email: string; readonly phone?: string }
    | { readonly email?: string; readonly phone: string }
  );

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

  /** The same lookup by phone number (`AUTH-1` phone path, `AUTH-2`). */
  async findByPhone(phone: string): Promise<User | null> {
    return this.users.findOne({
      where: { phoneIndex: this.blindIndex.forPhone(phone) },
    });
  }

  /** By blind index directly, for a caller that already computed one. */
  async findByEmailIndex(emailIndex: string): Promise<User | null> {
    return this.users.findOne({ where: { emailIndex } });
  }

  async findById(id: string): Promise<User | null> {
    return this.users.findOne({ where: { id } });
  }

  /**
   * Create an account.
   *
   * The unique indexes on `email_index` and `phone_index` are the real check,
   * not the `findBy*` a caller may have done first: two concurrent
   * registrations both see no row and both insert. Catching `23505` and
   * answering {@link EmailAlreadyRegisteredError} or
   * {@link PhoneAlreadyRegisteredError} is what turns that race into the same
   * message the sequential case produces — and the constraint name is what
   * tells the two apart, because an account can now collide on either.
   */
  async create(input: NewUser, manager?: EntityManager): Promise<User> {
    const repository = manager?.getRepository(User) ?? this.users;
    const now = new Date();

    const row = repository.create({
      ...this.emailColumns(input.email),
      ...this.phoneColumns(input.phone),
      emailVerifiedAt: input.emailVerified === true ? now : null,
      phoneVerifiedAt: input.phoneVerified === true ? now : null,
      displayName: input.displayName,
      country: input.country,
      locale: input.locale,
      userType: input.userType,
      homeBrandId: input.homeBrandId ?? null,
      status: 'active',
    });

    try {
      return await repository.save(row);
    } catch (error) {
      rethrowIdentifierConflict(error);
    }
  }

  /**
   * Attach a verified phone number to an existing account (`AUTH-2`).
   *
   * The number and its verification are set together, in one statement,
   * because this is only ever reached by way of a confirmed OTP — a path that
   * wrote the number and then failed before the timestamp would leave an
   * account holding an unverified number nobody can re-verify without changing
   * it first.
   */
  async setVerifiedPhone(userId: string, phone: string, manager?: EntityManager): Promise<void> {
    const repository = manager?.getRepository(User) ?? this.users;
    try {
      await repository.update(
        { id: userId },
        {
          ...this.phoneColumns(phone),
          phoneVerifiedAt: new Date(),
        },
      );
    } catch (error) {
      rethrowIdentifierConflict(error);
    }
  }

  /**
   * Attach a verified address to an account that has none — the social-login
   * path for an account created by phone.
   */
  async setVerifiedEmail(userId: string, email: string, manager?: EntityManager): Promise<void> {
    const repository = manager?.getRepository(User) ?? this.users;
    try {
      await repository.update(
        { id: userId },
        {
          ...this.emailColumns(email),
          emailVerifiedAt: new Date(),
        },
      );
    } catch (error) {
      rethrowIdentifierConflict(error);
    }
  }

  /** The account's address, decrypted, or null when it has none. */
  emailOf(user: User): string | null {
    return user.emailEncrypted === null
      ? null
      : this.cipher.decrypt('users.email', user.emailEncrypted);
  }

  /** The account's number, decrypted, or null when it has none. */
  phoneOf(user: User): string | null {
    return user.phoneEncrypted === null
      ? null
      : this.cipher.decrypt('users.phone', user.phoneEncrypted);
  }

  /** Mark the address verified. Idempotent: a second click changes nothing. */
  async markEmailVerified(userId: string, manager?: EntityManager): Promise<void> {
    const repository = manager?.getRepository(User) ?? this.users;
    await repository.update({ id: userId }, { emailVerifiedAt: new Date() });
  }

  /** Set the display name if the account has none — Apple's first-login capture. */
  async setDisplayNameIfEmpty(userId: string, displayName: string): Promise<void> {
    // `WHERE display_name IS NULL` rather than a read followed by a write: the
    // name a provider sends is a hint, and a hint must never overwrite what a
    // person typed, including one typed between this read and this write.
    await this.users
      .createQueryBuilder()
      .update(User)
      .set({ displayName })
      .where('id = :userId AND display_name IS NULL', { userId })
      .execute();
  }

  /**
   * The response shape every authenticated surface renders.
   *
   * Built here because it is the one place that may decrypt, and because a
   * `ClassSerializerInterceptor` on the entity would be a rule about what *not*
   * to expose — the wrong way round for a row holding two ciphertexts and two
   * blind indexes.
   */
  toAuthenticatedUser(user: User): AuthenticatedUser {
    return {
      id: user.id,
      email: this.emailOf(user),
      phone: this.phoneOf(user),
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

  private emailColumns(email: string | undefined): Partial<User> {
    return email === undefined
      ? {}
      : {
          emailEncrypted: this.cipher.encrypt('users.email', email),
          emailIndex: this.blindIndex.forEmail(email),
        };
  }

  private phoneColumns(phone: string | undefined): Partial<User> {
    return phone === undefined
      ? {}
      : {
          phoneEncrypted: this.cipher.encrypt('users.phone', phone),
          phoneIndex: this.blindIndex.forPhone(phone),
        };
  }
}

/**
 * Rethrow a write failure, naming a unique violation on either identifier.
 *
 * The constraint name is read rather than guessed at from which field the
 * caller supplied: a social sign-in creating an account supplies both, and
 * answering "that email is taken" for a phone collision sends the user to fix
 * the wrong field.
 *
 * `: never` is what lets the call sites write `throw rethrowIdentifierConflict(e)`
 * and still typecheck — the same shape `auth-error.mapper.ts` uses.
 */
function rethrowIdentifierConflict(error: unknown): never {
  if (error instanceof QueryFailedError) {
    const driver = error.driverError as { code?: string; constraint?: string } | undefined;
    if (driver?.code === UNIQUE_VIOLATION) {
      throw driver.constraint === 'users_phone_index_key'
        ? new PhoneAlreadyRegisteredError()
        : new EmailAlreadyRegisteredError();
    }
  }
  throw error;
}
