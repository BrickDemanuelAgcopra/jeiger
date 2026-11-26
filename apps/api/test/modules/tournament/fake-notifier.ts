/**
 * TASK-244i: the two ports a tournament test supplies by hand — the notifier
 * (records what a service decided to announce after its commit) and the
 * contact vault (a reversible "seal" with no key material).
 */

import type {
  ContactField,
  ContactVault,
} from '../../../src/modules/identity/crypto/contact-vault.port.js';
import type {
  TournamentNotice,
  TournamentNotifier,
} from '../../../src/modules/tournament/tournament-notifier.service.js';

export class FakeNotifier {
  readonly sent: TournamentNotice[] = [];

  async send(notices: readonly TournamentNotice[]): Promise<void> {
    this.sent.push(...notices);
  }

  asNotifier(): TournamentNotifier {
    return this as unknown as TournamentNotifier;
  }

  kinds(): string[] {
    return this.sent.map((notice) => notice.kind);
  }
}

export class FakeVault implements ContactVault {
  readonly sealed: { field: ContactField; value: string }[] = [];

  seal(field: ContactField, value: string): { envelope: Buffer; index: string } {
    this.sealed.push({ field, value });
    return { envelope: Buffer.from(`sealed:${field}:${value}`, 'utf8'), index: `index:${value}` };
  }

  open(field: ContactField, envelope: Buffer): string {
    const text = envelope.toString('utf8');
    const prefix = `sealed:${field}:`;
    if (!text.startsWith(prefix)) throw new Error('wrong column');
    return text.slice(prefix.length);
  }
}
