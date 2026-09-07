/**
 * A request that reuses an `Idempotency-Key` in a way that cannot be answered.
 *
 * `@jeiger/contracts` gives this its own error code, `idempotency_conflict`,
 * separate from the generic `conflict` a 409 usually carries — because the two
 * mean opposite things to a client. A `conflict` says "your request lost a
 * race, look at the current state and decide"; an `idempotency_conflict` says
 * "your key is being used for something else, generate a new one". Branching on
 * the HTTP status alone cannot tell them apart, and clients branch on `code`.
 */

import { ConflictException } from '@nestjs/common';

/**
 * No body: `ConflictException`'s own constructor already takes the message, and
 * the type is the whole point — the filter matches on `instanceof`.
 */
export class IdempotencyConflictException extends ConflictException {}
