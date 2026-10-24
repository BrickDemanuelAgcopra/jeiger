/**
 * `/api/v1/me/country-hints` — where the signed-in person probably is, from
 * their own account (TASK-133 · `EVT-6`, PRD §12 q1236).
 *
 * The web's phone box defaults its country picker from the edge's visitor
 * country first; prod has none (nginx-direct, no Cloudflare), so the next
 * steps are the account's `country` and the country of the account's own
 * phone. The answer is those two alpha-2 codes and **never the number**: the
 * caller wants a country, and a decrypted phone number crossing to the web
 * server for it would be PII moved for nothing.
 *
 * Authenticated and scoped by `principal.id`, so it can only describe the
 * caller. **No `@Requires()`**: it is a read of one's own account, and it is
 * not `@AuthThrottle()` either, because the event edit page asks it on every
 * view and the `/auth/*` bucket is sized for sign-in attempts.
 */

import { Controller, Get, UnauthorizedException } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CountryCodeSchema, type MyCountryHints } from '@jeiger/contracts';
import parsePhoneNumberFromString from 'libphonenumber-js/max';

import { CurrentUser } from './current-user.decorator.js';
import { MyCountryHintsDto } from './dto/account.dto.js';
import type { Principal } from './identity.types.js';
import { UserStore } from './user-store.service.js';

/**
 * The country an E.164 number is in, or `null`: a non-geographic number
 * (`+800…`), a number the metadata does not hold as valid, or no number.
 */
export function phoneCountryOf(phone: string | null): MyCountryHints['phoneCountry'] {
  if (phone === null) return null;
  const parsed = parsePhoneNumberFromString(phone);
  if (parsed?.isValid() !== true) return null;
  const country = CountryCodeSchema.safeParse(parsed.country);
  return country.success ? country.data : null;
}

@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'No or invalid access token.' })
@Controller({ path: 'me', version: '1' })
export class MeCountryHintsController {
  constructor(private readonly users: UserStore) {}

  @Get('country-hints')
  @ApiOperation({
    summary: 'The caller’s own country and the country of their own phone (TASK-133).',
    description:
      'What the web’s phone box defaults its country picker from when the edge sends no ' +
      'visitor country (PRD §12 q1236). Two ISO-3166-1 alpha-2 codes, either `null`; the ' +
      'phone number itself is never returned.',
  })
  @ApiOkResponse({ type: MyCountryHintsDto })
  async hints(@CurrentUser() principal: Principal): Promise<MyCountryHintsDto> {
    const user = await this.users.findById(principal.id);
    if (user === null) throw new UnauthorizedException();
    const country = CountryCodeSchema.safeParse(user.country);
    return {
      country: country.success ? country.data : null,
      phoneCountry: phoneCountryOf(this.users.phoneOf(user)),
    };
  }
}
