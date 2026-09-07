/**
 * `@RequiresIdempotencyKey()` — make the `Idempotency-Key` header mandatory.
 *
 * CLAUDE.md: "Idempotency keys required on payment/invitation endpoints." The
 * interceptor honours the header wherever it appears; this decorator is what
 * turns "honoured if present" into "rejected if absent" on the routes where a
 * double submission means a double charge or a second invitation.
 */

import { SetMetadata } from '@nestjs/common';

export const REQUIRES_IDEMPOTENCY_KEY = 'jeiger:requires-idempotency-key';

export const RequiresIdempotencyKey = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRES_IDEMPOTENCY_KEY, true);
