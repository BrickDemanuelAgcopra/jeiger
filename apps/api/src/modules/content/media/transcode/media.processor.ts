/**
 * The `media` queue (`MED-1`).
 *
 * Thin on purpose: the work is `TranscodeService`, and what this class adds is
 * the two things `JeigerWorkerHost` requires of every processor — an idempotent
 * handler and a dead-letter destination. An unknown job name is thrown rather
 * than ignored, so a producer bug ends up somewhere a person can see it instead
 * of being silently drained.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../../infra/queue/base.processor.js';
import type { QueueName } from '../../../../infra/queue/queue.constants.js';
import { QueueService } from '../../../../infra/queue/queue.service.js';
import { MEDIA_QUEUE, TRANSCODE_JOB } from '../media.constants.js';
import type { TranscodeJob } from './transcode.job.js';
import { TranscodeService } from './transcode.service.js';

@Injectable()
@Processor(MEDIA_QUEUE)
export class MediaProcessor extends JeigerWorkerHost<TranscodeJob, string> {
  protected readonly queue: QueueName = MEDIA_QUEUE;

  constructor(
    queues: QueueService,
    private readonly transcodes: TranscodeService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<TranscodeJob>): Promise<string> {
    if (job.name !== TRANSCODE_JOB) {
      throw new Error(`Unknown job "${job.name}" on the media queue.`);
    }
    return this.transcodes.run(job.data.mediaId);
  }
}
