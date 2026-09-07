/**
 * `user_identities` — one social account linked to one JEIGER account
 * (`AUTH-1`, feature map §1 "Social login: Google, Apple, Facebook").
 *
 * Not in PDD §5.2, which writes `users` with an `email` and a `phone` and no
 * third identifier. It has to exist all the same: a provider identifies a
 * person by an opaque `sub` that is stable for that provider and is *not* the
 * address — Apple issues a private relay address that can be turned off, and
 * Google's address can be changed — so storing only the address would silently
 * unlink an account the day its owner changed it. Recorded as PRD §12
 * question 20.
 *
 * **Two uniqueness rules, and each prevents a different confusion.**
 * `(provider, subject)` stops two JEIGER accounts claiming one Google account,
 * which is the `already_linked` refusal. `(user_id, provider)` stops one JEIGER
 * account holding two Google links, which would make "unlink Google" ambiguous.
 *
 * **The provider's address is a blind index, not text and not a ciphertext.**
 * What this table needs the address for is one question — "does the address
 * this provider asserted already have an account?" — and a blind index answers
 * it with an indexed equality. Storing it readably would put a second copy of a
 * PII column outside `users`, where the encryption and the erasure job both
 * live; storing it encrypted would make the lookup impossible. The settings
 * screen renders the address from the `users` row that owns the link.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { OauthProvider } from '@jeiger/contracts';

@Entity({ name: 'user_identities' })
@Index('user_identities_provider_subject_key', ['provider', 'subject'], { unique: true })
@Index('user_identities_user_provider_key', ['userId', 'provider'], { unique: true })
export class UserIdentity {
  /** See `AdminAudit` and `User` for why the default is a database default. */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `google | apple | facebook`; a CHECK constraint mirrors `OAUTH_PROVIDERS`. */
  @Column({ type: 'text' })
  provider!: OauthProvider;

  /**
   * The provider's `sub` claim.
   *
   * Opaque, stable, and for Apple and Facebook *pairwise* — the same person
   * signing into a different application gets a different value. It is never
   * shown to a user and never leaves the server.
   */
  @Column({ type: 'text' })
  subject!: string;

  /** Blind index of the address the provider asserted. See the header. */
  @Column({ name: 'email_index', type: 'text', nullable: true })
  emailIndex!: string | null;

  @CreateDateColumn({ name: 'linked_at', type: 'timestamptz' })
  linkedAt!: Date;

  /** Null until the link is used to sign in; the settings screen renders it. */
  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;
}
