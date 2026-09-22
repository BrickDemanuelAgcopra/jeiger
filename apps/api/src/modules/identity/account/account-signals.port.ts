/**
 * `ACCOUNT_SIGNALS` — the device and account facts the Deception Detector
 * counts (`TS-3`, P85b · TASK-085b; ADR-100).
 *
 * Feature map §31 row 4 asks for "Deception Detector (**behavior/device risk
 * scoring**, model versioning)". The behaviour half is `modules/trust`'s own —
 * reports filed about somebody, cases a moderator actioned — but the device
 * half is `user_devices`, and nothing outside this folder may read it.
 *
 * So this is the fourth narrow port on `identity`, beside `CONTACT_VAULT`,
 * `CREDENTIAL_VAULT` and `ROOM_TOKENS`, and it is built to the same rule: it
 * answers **numbers**, never rows. A caller cannot learn a device hash, a user
 * agent, a platform or the identity of any other account sharing a device —
 * only how many there are. That is the whole of what a risk score needs, and it
 * is the difference between a signal and a way to enumerate somebody's devices
 * from another module.
 *
 * **No IP address leaves here in any form, not even a hash.** `user_devices`
 * keeps a keyed hash so a support agent can tell "same network" from
 * "somewhere else" during an account-takeover report (PDD §15, P12's lawful
 * basis), and a nightly risk score is not that. A "same IP as another account"
 * signal would also be catastrophically wrong behind carrier-grade NAT, which
 * is most of the mobile internet.
 *
 * A token rather than the class, so a unit test supplies four lines instead of
 * a database.
 */

/** What an account looks like from `identity`. Every field may be absent. */
export interface AccountSignals {
  /** How long since the row was created. */
  readonly accountAgeHours: number;
  /** Devices bound to the account. */
  readonly deviceCount: number;
  /**
   * How many of them have also been seen on **another** account.
   *
   * A count and never a list: "this phone is also two other people's" is the
   * signal, and which two is a question for a moderator with a case open, not
   * for a scoring job in another module.
   */
  readonly sharedDeviceCount: number;
  readonly emailVerified: boolean | null;
  readonly phoneVerified: boolean | null;
}

export interface AccountSignalsPort {
  /**
   * The facts for one account, or `null` when there is no such account.
   *
   * `null` rather than a throw for a missing row, because a detector scoring a
   * list of account ids it got from somewhere else must treat "deleted since"
   * as "nothing to score" rather than as a failure. Every other failure — an
   * unreachable database — throws, because a detector must not read an outage
   * as an innocent account.
   */
  signalsFor(userId: string, now?: Date): Promise<AccountSignals | null>;
}

export const ACCOUNT_SIGNALS = Symbol.for('jeiger:identity:account-signals');
