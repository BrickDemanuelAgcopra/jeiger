/**
 * S3-compatible object storage and the CDN in front of the public bucket
 * (ADR-005, CLAUDE.md → Media & upload safety).
 *
 * Global: `content` (media library), `profile`, `business`, `event` and the
 * transcode worker all address objects, and every one of them must do it
 * through signed URLs rather than a client of its own.
 *
 * Not part of `/health/ready`. Object storage being unreachable degrades media
 * upload and delivery; it does not stop the API answering feed, event or game
 * requests, and removing every pod from the Service over it would turn a media
 * outage into a total one.
 */

import { Global, Module } from '@nestjs/common';

import { StorageService } from './storage.service.js';

@Global()
@Module({
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
