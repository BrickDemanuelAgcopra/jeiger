import { BadRequestException } from '@nestjs/common';

import { AnalyticsRangeError } from './read/analytics-read.service.js';

/** A range or metric the caller asked for that cannot be read is their 400, not our 500. */
export async function translateAnalyticsError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AnalyticsRangeError) throw new BadRequestException(error.message);
    throw error;
  }
}
