/**
 * Every read and write of `user_identities`, in one place (`AUTH-1`).
 *
 * The same argument `UserStore` makes: the provider's asserted address is
 * stored as a blind index and never as text, and if two call sites computed
 * that index differently one of them would create a row nothing can find. So
 * `BlindIndex` is injected here and the lookups are the only way in.
 *
 * `findBySubject` is the *first* question every sign-in asks, and it is an
 * indexed equality on `(provider, subject)` — the pair that is UNIQUE, which is
 * what makes "one provider account belongs to one JEIGER account" a database
 * rule rather than a race between two concurrent first sign-ins.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { LinkedIdentity, OauthProvider } from '@jeiger/contracts';
import { QueryFailedError, Repository, type EntityManager } from 'typeorm';

import { BlindIndex } from '../crypto/blind-index.js';
import { UserIdentity } from '../entities/user-identity.entity.js';
import { OauthRejectedError } from '../identity.types.js';

/** PostgreSQL's `unique_violation`. */
const UNIQUE_VIOLATION = '23505';

@Injectable()
export class IdentityLinkStore {
  constructor(
    @InjectRepository(UserIdentity) private readonly identities: Repository<UserIdentity>,
    private readonly blindIndex: BlindIndex,
  ) {}

  /** The link for one provider account, or null. The first question a sign-in asks. */
  async findBySubject(provider: OauthProvider, subject: string): Promise<UserIdentity | null> {
    return this.identities.findOne({ where: { provider, subject } });
  }

  /** Every link on one account — what the connected-accounts screen renders. */
  async listFor(userId: string): Promise<UserIdentity[]> {
    return this.identities.find({ where: { userId }, order: { linkedAt: 'ASC' } });
  }

  /**
   * Create the link.
   *
   * The unique indexes are the real check, not a `findBySubject` the caller may
   * have done first: two concurrent first sign-ins both see no row and both
   * insert. `23505` becomes `already_linked`, which is the same answer the
   * sequential case gives.
   */
  async link(
    userId: string,
    provider: OauthProvider,
    subject: string,
    email: string | null,
    manager?: EntityManager,
  ): Promise<UserIdentity> {
    const repository = manager?.getRepository(UserIdentity) ?? this.identities;
    const row = repository.create({
      userId,
      provider,
      subject,
      emailIndex: email === null ? null : this.blindIndex.forEmail(email),
      lastUsedAt: new Date(),
    });

    try {
      return await repository.save(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new OauthRejectedError(
          'already_linked',
          'That account is already connected to a different JEIGER account.',
        );
      }
      throw error;
    }
  }

  /** Record that a link was just used to sign in. Best-effort, never on the path. */
  async touch(id: string): Promise<void> {
    await this.identities.update({ id }, { lastUsedAt: new Date() });
  }

  /** Remove a link. Returns how many rows went, so `0` is "there was none". */
  async unlink(userId: string, provider: OauthProvider): Promise<number> {
    // Scoped by `userId` in the query rather than checked afterwards, for the
    // reason `SessionService.revokeOne` gives: a `WHERE` clause cannot be
    // forgotten the way a follow-up `if` can.
    const result = await this.identities.delete({ userId, provider });
    return result.affected ?? 0;
  }

  /**
   * The settings-screen row.
   *
   * The address comes from the `users` row the caller already has — this table
   * holds only an index of it — so the caller passes it in rather than this
   * store growing a join into another module's table.
   */
  toLinkedIdentity(row: UserIdentity, email: string | null): LinkedIdentity {
    return {
      provider: row.provider,
      // Only when it is the address this link actually asserted. An account
      // whose email changed since should not have the old link relabelled.
      email: email !== null && this.matchesEmail(row, email) ? email : null,
      linkedAt: row.linkedAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    };
  }

  /** True when this link was made against the given address. */
  matchesEmail(row: UserIdentity, email: string): boolean {
    return (
      row.emailIndex !== null && BlindIndex.equals(row.emailIndex, this.blindIndex.forEmail(email))
    );
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code === UNIQUE_VIOLATION
  );
}
