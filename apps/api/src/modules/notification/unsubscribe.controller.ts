/**
 * `/api/v1/notifications/unsubscribe` — feature map §32's "marketing opt-in/
 * unsubscribe".
 *
 * `@Public()`, and it has to be: the recipient clicks this in a mail client on a
 * device that has never logged in, and very often it is not a person at all but
 * the mail provider's own List-Unsubscribe fetcher. The signed token is the
 * authorization; see `unsubscribe-token.ts` for why it is an HMAC with its own
 * secret and no expiry.
 *
 * **Two verbs, and the split is RFC 8058's.**
 *
 *  - `GET` **previews**. It verifies the token and reports what would happen,
 *    changing nothing. That is not politeness: mail clients and corporate link
 *    scanners fetch every URL in a message, and a `GET` that unsubscribed would
 *    unsubscribe people who never clicked.
 *  - `POST` **performs**. It is what `List-Unsubscribe-Post:
 *    List-Unsubscribe=One-Click` tells the mail client to send, and what the
 *    confirmation page's button submits.
 *
 * **An invalid token is a 400 with no detail.** Not a 404 and not "bad
 * signature": the endpoint is anonymous, and telling a forger which part of
 * their token was wrong is an oracle.
 *
 * **Neither route carries `@Requires()`.** There is no principal to resolve a
 * capability for, and an unsubscribe that a plan could withhold is not one.
 * P35's sweep records the waiver as `signed-callback`, beside the Stripe
 * webhook, because that is what this is: a caller authorised by a signature.
 *
 * The write is a **suppression entry**, which works for a recipient with no
 * account — the invited non-user of `CS-5` — and is what the next send checks
 * first. When the token also names a user, their own preference rows are
 * switched off for that channel too, so the settings screen agrees with the
 * choice they made from an email instead of claiming they are subscribed to
 * something that will never arrive.
 */

import { BadRequestException, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../common/decorators/public.decorator.js';
import { EnvService } from '../../env/env.service.js';
import {
  UnsubscribeBodyDto,
  UnsubscribeQueryDto,
  UnsubscribeResponse,
} from './dto/notifications.dto.js';
import { PreferencesService } from './preferences.service.js';
import { SuppressionService } from './suppression.service.js';
import { verifyUnsubscribeToken, type UnsubscribePayload } from './unsubscribe-token.js';

@ApiTags('notifications')
@Controller({ path: 'notifications/unsubscribe', version: '1' })
export class UnsubscribeController {
  constructor(
    private readonly suppression: SuppressionService,
    private readonly preferences: PreferencesService,
    private readonly env: EnvService,
  ) {}

  @Public()
  @Get()
  @ApiOperation({
    summary: 'What this unsubscribe link would do. Changes nothing.',
    description:
      'A GET is safe on purpose: mail clients and link scanners fetch every URL in a message, and ' +
      'a GET that unsubscribed would unsubscribe people who never clicked.',
  })
  @ApiOkResponse({ type: UnsubscribeResponse })
  @ApiBadRequestResponse({ description: 'The token is missing, malformed or not signed by us.' })
  preview(@Query() query: UnsubscribeQueryDto): UnsubscribeResponse {
    const payload = this.verify(query.token);
    return {
      unsubscribed: false,
      channel: payload.channel,
      message: `Confirm to stop receiving ${payload.channel} messages at this address.`,
    };
  }

  @Public()
  @Post()
  @ApiOperation({
    summary: 'Stop sending to this address on this channel.',
    description:
      'What RFC 8058 one-click unsubscribe posts, and what the confirmation page submits. ' +
      'Idempotent: unsubscribing twice is one suppression entry.',
  })
  @ApiOkResponse({ type: UnsubscribeResponse })
  @ApiBadRequestResponse({ description: 'The token is missing, malformed or not signed by us.' })
  async unsubscribe(
    @Query() query: UnsubscribeQueryDto,
    @Body() body: UnsubscribeBodyDto,
  ): Promise<UnsubscribeResponse> {
    // The token may arrive in the query (the confirmation page's button) or in
    // the body (a mail client's one-click POST, which does not re-send the
    // query string in every implementation).
    const payload = this.verify(body.token ?? query.token);

    await this.suppression.suppressHash(
      payload.channel,
      payload.addressHash,
      'unsubscribe',
      payload.templateKey,
    );

    if (payload.userId !== undefined) {
      await this.preferences.optOutOfChannel(payload.userId, payload.channel);
    }

    return {
      unsubscribed: true,
      channel: payload.channel,
      message: `You will no longer receive ${payload.channel} messages at this address.`,
    };
  }

  private verify(token: string | undefined): UnsubscribePayload {
    const payload =
      token === undefined
        ? undefined
        : verifyUnsubscribeToken(token, this.env.get('NOTIFICATION_UNSUBSCRIBE_SECRET'));
    // One message for every failure mode: see the header.
    if (payload === undefined) throw new BadRequestException('This unsubscribe link is not valid.');
    return payload;
  }
}
