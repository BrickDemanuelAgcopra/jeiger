/**
 * `user_credentials` — the Argon2id password, in a table of its own.
 *
 * Split from `users` deliberately. Every read of an account — a profile page, a
 * participant list, an admin console row — selects from `users`, and a password
 * hash that rides along on all of them is a hash that ends up in a log, a cache
 * and a serialised response sooner or later. Keeping it one join away means the
 * only code that can load it is code that asked for it by name.
 *
 * It is also the shape the rest of `AUTH-*` wants: P11 adds OIDC identities and
 * P12 adds TOTP secrets and passkeys, each as its own credential table beside
 * this one, and an account with no password (social-only) is simply a `users`
 * row with no `user_credentials` row.
 *
 * The hash is Argon2's PHC string, which carries its own parameters — see
 * `crypto/password-hasher.ts` for why that matters and how a rehash happens.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'user_credentials' })
export class UserCredential {
  /** Also the foreign key: one password per account, enforced by the primary key. */
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`. */
  @Column({ name: 'password_hash', type: 'text' })
  passwordHash!: string;

  /**
   * When the password last changed.
   *
   * Not decoration: `AUTH-3` says a reset invalidates sessions, and this column
   * is what lets a support agent answer "was this account's password changed
   * before or after the report came in".
   */
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
