/**
 * Every `@Query()` DTO in `modules/rsvp`, given what a query string actually
 * delivers (P86c).
 *
 * ## What this catches, and how it was found
 *
 * **A query parameter is a string.** The global `ValidationPipe` transforms,
 * but `class-transformer` will not coerce `"5"` to `5` unless the property says
 * what it is — `@Type(() => Number)`, or a `@Transform`. Without it a numeric
 * property fails `@IsInt`, `@Min` and `@Max` at once, and the route answers
 * **400 to every caller that passes the parameter** while answering 200 to one
 * that passes nothing.
 *
 * `AttendanceHistoryQueryDto` shipped that way at P86a. `GET /me/attendance`
 * was fine bare — which is how it was walked — and a 400 with five field
 * errors the moment anything paged it. `apps/web`'s attendance history was the
 * first caller to pass `?limit=`, and the failure was not a broken list: a 400
 * is not one of the statuses the read layer folds into "this section is not for
 * you", so it threw and error-boundaried the whole screen.
 *
 * Every other DTO in the module already had the transform. A unit test could
 * not have seen it — nothing constructs a DTO — and the OpenAPI digest records
 * the *documented* type, which was `number` and correct.
 *
 * So this validates each of them the way an HTTP request does: strings in,
 * numbers expected out.
 */

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  AdminAttendanceQueryDto,
  AdminWaitlistQueryDto,
} from '../../../src/modules/rsvp/dto/admin-waitlist.dto.js';
import { AdminRsvpQueryDto } from '../../../src/modules/rsvp/dto/admin-rsvp.dto.js';
import { AdminTicketQueryDto } from '../../../src/modules/rsvp/dto/ticket.dto.js';
import { AttendanceHistoryQueryDto } from '../../../src/modules/rsvp/dto/waitlist.dto.js';

/** What Express hands the pipe: every value a string, as a URL carries it. */
function fromQuery<T extends object>(
  dto: new () => T,
  query: Readonly<Record<string, string | string[]>>,
): { readonly instance: T; readonly errors: readonly string[] } {
  const instance = plainToInstance(dto, query, { enableImplicitConversion: false });
  const errors = validateSync(instance as object, {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).map((error) => error.property);
  return { instance, errors };
}

describe('the paging parameters every list route takes', () => {
  const PAGED = [
    ['AttendanceHistoryQueryDto', AttendanceHistoryQueryDto],
    ['AdminWaitlistQueryDto', AdminWaitlistQueryDto],
    ['AdminAttendanceQueryDto', AdminAttendanceQueryDto],
    ['AdminRsvpQueryDto', AdminRsvpQueryDto],
  ] as const;

  it.each(PAGED)('takes %s’s limit and offset as the strings a URL carries', (name, dto) => {
    const { instance, errors } = fromQuery(dto, { limit: '5', offset: '10' });
    expect(errors, `${name} refused a query string`).toEqual([]);
    expect(instance).toMatchObject({ limit: 5, offset: 10 });
  });

  it.each(PAGED)('still accepts %s with nothing at all, because both are optional', (_, dto) => {
    expect(fromQuery(dto, {}).errors).toEqual([]);
  });

  it.each(PAGED)('still refuses %s a limit outside its bounds', (_, dto) => {
    // The transform must not swallow the rule it exists to let run.
    expect(fromQuery(dto, { limit: '0' }).errors).toContain('limit');
    expect(fromQuery(dto, { limit: '101' }).errors).toContain('limit');
    expect(fromQuery(dto, { offset: '-1' }).errors).toContain('offset');
  });

  it('pages ticket orders by page number, which is the one that differs', () => {
    // `AdminTicketQueryDto` takes `page`, not `limit`/`offset` — worth pinning,
    // because a reader who assumed otherwise would build a paginator that
    // silently always showed page one.
    const { instance, errors } = fromQuery(AdminTicketQueryDto, { page: '3' });
    expect(errors).toEqual([]);
    expect(instance).toMatchObject({ page: 3 });
    expect(fromQuery(AdminTicketQueryDto, { page: '0' }).errors).toContain('page');
  });
});

describe('a repeated status filter', () => {
  /*
   * A query parameter that appears once arrives as a **string** and not an
   * array (P55's finding), so each of these wraps a scalar with `@Transform`.
   * Both shapes have to pass, because a console offering one status sends one.
   */
  it('takes one status and several', () => {
    expect(fromQuery(AdminWaitlistQueryDto, { status: 'waiting' })).toMatchObject({
      errors: [],
      instance: { status: ['waiting'] },
    });
    expect(fromQuery(AdminWaitlistQueryDto, { status: ['waiting', 'offered'] })).toMatchObject({
      errors: [],
      instance: { status: ['waiting', 'offered'] },
    });
  });

  it('refuses a status the catalogue does not have', () => {
    expect(fromQuery(AdminAttendanceQueryDto, { status: 'undecided' }).errors).toContain('status');
  });

  it('takes the two attendance statuses §40’s screens filter on', () => {
    for (const status of ['checked_in', 'no_show']) {
      expect(fromQuery(AdminAttendanceQueryDto, { status }).errors, status).toEqual([]);
    }
  });
});
