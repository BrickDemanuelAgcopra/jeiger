/**
 * SDK licensing's refusals, rows and the narrow Redis port its gateway and
 * meter use (TASK-107c).
 */

import type {
  SdkBillingStatus,
  SdkEngine,
  SdkGatewayRefusal,
  SdkKeyStatus,
  SdkLicenceState,
  SdkRejection,
  SdkUsageMonthStatus,
} from '@jeiger/contracts';

/** A licence manager refusal the controllers map to a status (`sdk.http.ts`). */
export class SdkRejectedError extends Error {
  constructor(
    readonly reason: SdkRejection,
    message: string,
    /** For `invalid`: which part of the value its schema refused. */
    readonly fieldErrors: readonly { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'SdkRejectedError';
  }
}

/** The engine gateway's refusal (ADR-172 §6). Never metered. */
export class SdkGatewayError extends Error {
  constructor(
    readonly reason: SdkGatewayRefusal,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'SdkGatewayError';
  }
}

export interface SdkLicenceRow {
  readonly id: string;
  readonly partnerId: string;
  readonly name: string;
  readonly engines: readonly SdkEngine[];
  readonly rateLimitPerMinute: number;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly state: SdkLicenceState;
  readonly stateReason: string | null;
  /** TASK-107d: `past_due` while a bill has failed (ADR-173 §4). */
  readonly billingStatus: SdkBillingStatus;
  /** TASK-107d: whose saved card the next bill is charged to. */
  readonly payerUserId: string | null;
  /** TASK-107d: the first activation; nothing before it is billed. */
  readonly activatedAt: Date | null;
  /** TASK-107d: when it was ended; nothing after it is billed. */
  readonly endedAt: Date | null;
  readonly createdBy: string | null;
  readonly updatedBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SdkKeyRow {
  readonly id: string;
  readonly licenceId: string;
  readonly name: string;
  readonly prefix: string;
  readonly allowedCidrs: readonly string[];
  readonly status: SdkKeyStatus;
  readonly lastUsedAt: Date | null;
  readonly createdBy: string | null;
  readonly revokedBy: string | null;
  readonly createdAt: Date;
  readonly revokedAt: Date | null;
}

export interface SdkUsageDailyRow {
  readonly licenceId: string;
  readonly day: string;
  readonly engine: SdkEngine;
  readonly calls: number;
}

export interface SdkUsageMonthlyRow {
  readonly licenceId: string;
  readonly month: string;
  readonly engine: SdkEngine;
  readonly calls: number;
  readonly status: SdkUsageMonthStatus;
  readonly computedAt: Date;
  readonly closedAt: Date | null;
}

/** A key and its licence, read in one query on every engine call. */
export interface SdkCaller {
  readonly key: SdkKeyRow;
  readonly licence: SdkLicenceRow;
}

/** The Redis commands the gateway, the meter and the licensee cache use (`cache` role). */
export interface SdkRedis {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, secondsToken: 'EX', seconds: number): Promise<'OK' | null>;
  hincrby(key: string, field: string, increment: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
  sadd(key: string, ...members: string[]): Promise<number>;
  spop(key: string, count: number): Promise<string[]>;
}
