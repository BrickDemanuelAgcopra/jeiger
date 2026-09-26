/**
 * Platform campaigns' refusals (P90d), and the one place they become statuses —
 * the broadcast module's shape, so a console reads `details.reason` and
 * `details.fieldErrors` the way it already does (P88d).
 */

import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

export type CampaignRejection = 'flag' | 'not_found' | 'invalid' | 'empty_audience' | 'throttled';

export interface CampaignFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export class CampaignRejectedError extends Error {
  constructor(
    readonly reason: CampaignRejection,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CampaignRejectedError';
  }
}

export const campaignsOff = (): CampaignRejectedError =>
  new CampaignRejectedError('flag', 'Campaigns are switched off, so nothing new can be sent.');

export const campaignMissing = (): CampaignRejectedError =>
  new CampaignRejectedError('not_found', 'There is no such campaign.');

export const invalidCampaign = (
  fieldErrors: readonly CampaignFieldError[],
): CampaignRejectedError =>
  new CampaignRejectedError('invalid', 'The campaign could not be sent as written.', {
    fieldErrors,
  });

export const emptyCampaignAudience = (): CampaignRejectedError =>
  new CampaignRejectedError(
    'empty_audience',
    'Nobody in this place has opted in to marketing, so there is nobody to send it to.',
  );

export const campaignThrottled = (
  resetsAt: Date,
  limit: { max: number; windowHours: number },
): CampaignRejectedError =>
  new CampaignRejectedError(
    'throttled',
    `This place has already had ${String(limit.max)} campaign${limit.max === 1 ? '' : 's'} in ${String(limit.windowHours)} hours.`,
    { scope: 'place', resetsAt: resetsAt.toISOString(), ...limit },
  );

export async function translateCampaignError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof CampaignRejectedError)) throw error;
    const body = { message: error.message, ...error.details };
    switch (error.reason) {
      case 'flag': {
        throw new ForbiddenException({ ...body, reason: 'flag' });
      }
      case 'not_found': {
        throw new NotFoundException(error.message);
      }
      case 'throttled': {
        throw new HttpException({ ...body, reason: 'throttled' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      case 'invalid':
      case 'empty_audience': {
        throw new UnprocessableEntityException({ ...body, reason: error.reason });
      }
    }
  }
}
