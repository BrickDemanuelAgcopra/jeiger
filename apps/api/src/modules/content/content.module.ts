/**
 * `modules/content` — reviews, media, collections and Q&A (PDD §4, `REV-*`,
 * `MED-*`, `COL-*`, `QA-*`).
 *
 * **Opened by P17 with one slice: the media pipeline (`MED-1`).** P22 adds
 * collections and reviews, P85 replaces the moderation pass with AI detectors.
 *
 * `@Global()`, and for exactly one reason: `MediaOwnerRegistry`. Every module
 * that owns an entity with a gallery — `profile` (P18), `business` (P19),
 * `product` (P20), `review` (P22), `group` (P42), `event` (P43) — has to
 * register a contributor into it, and the alternative is each of them importing
 * this module, which is the import graph `ConfigModule`, `FlagsModule` and
 * `GeoModule` are `@Global()` to avoid.
 *
 * **P17 claimed `profile` here and P18 took it back**, which is the pattern
 * working rather than a correction: this module could answer "the owner is the
 * uploader" and could not answer "who else may see it", and profile privacy is
 * `PROF-5`. `ProfileMediaOwnerContributor` now lives in `modules/profile` and
 * asks its own rules.
 *
 * Two things are exported and no more: that registry, and `MEDIA_LOOKUP` — a
 * two-method port over `MediaStore` so P18 can ask whether a profile has a
 * photo, and whether a media id is the answerer's own, without this module
 * exporting its store. A module that
 * wants to *attach* media does it over HTTP, never by injecting
 * `MediaService`.
 *
 * `forRoot({ processors })` is the `api-core` / `api-worker` split, the same
 * shape `GeoModule` and `IdentityModule` use. `BullModule.registerQueue` is
 * what turns the `@Processor('media')` provider into a running worker; without
 * it a transcode job sits in the queue forever and nothing says why.
 *
 * **`MulterModule.registerAsync` is here rather than on the controller.** The
 * scratch directory is a deployment fact (`MEDIA_TMP_DIR`, a tmpfs in a
 * read-only container) and a decorator cannot read one. Nest merges these
 * module options with any local ones in `FileInterceptor`, so registering them
 * once is what keeps the ceiling and the destination in a single place.
 *
 * The two ffmpeg ports and the moderation pipeline are bound to **tokens**, so
 * P85 rebinds the pipeline and a unit test binds a fake transcoder without
 * either importing what it is replacing.
 */

import { BullModule } from '@nestjs/bullmq';
import { Global, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { tmpdir } from 'node:os';

import { EnvModule } from '../../env/env.module.js';
import { EnvService } from '../../env/env.service.js';
import { AdminMediaController } from './media/admin-media.controller.js';
import { MediaReportRow } from './media/entities/media-report.entity.js';
import { MediaRow } from './media/entities/media.entity.js';
import { GalleryController } from './media/gallery.controller.js';
import { GalleryService } from './media/gallery.service.js';
import { MediaController } from './media/media.controller.js';
import { MediaDataRightsContributor } from './media/media-data-rights.contributor.js';
import { MEDIA_LOOKUP } from './media/media-lookup.port.js';
import { MediaEvents } from './media/media.events.js';
import { MediaService } from './media/media.service.js';
import { MediaStore } from './media/media.store.js';
import {
  MEDIA_QUEUE,
  UPLOAD_HARD_CEILING_BYTES,
  UPLOAD_MAX_FILES,
} from './media/media.constants.js';
import { MODERATION_PIPELINE } from './media/moderation/moderation.tokens.js';
import {
  REJECTED_HASH_LOOKUP,
  RulesOnlyModerationPass,
} from './media/moderation/rules-only.pass.js';
import { MediaOwnerRegistry } from './media/owners/media-owner.registry.js';
import { MediaPublicationService } from './media/publication.service.js';
import { MediaProcessor } from './media/transcode/media.processor.js';
import { TranscodeService } from './media/transcode/transcode.service.js';
import { VIDEO_PROBE, VIDEO_TRANSCODER } from './media/transcode/transcode.tokens.js';
import { FfprobeVideoProbe } from './media/transcode/video.probe.js';
import { FfmpegVideoTranscoder } from './media/transcode/video.transcoder.js';

/** The classes only `api-worker` instantiates. */
const PROCESSORS: Provider[] = [MediaProcessor];

export interface ContentModuleOptions {
  /**
   * Whether this process *drains* the media queue, or only enqueues onto it.
   *
   * True in `api-worker`, which is the only image that ships ffmpeg; false in
   * `api-core`, which accepts a video and never spawns anything.
   */
  readonly processors: boolean;
}

@Global()
@Module({})
export class ContentModule {
  static forRoot(options: ContentModuleOptions): DynamicModule {
    return {
      module: ContentModule,
      imports: [
        TypeOrmModule.forFeature([MediaRow, MediaReportRow]),
        MulterModule.registerAsync({
          imports: [EnvModule],
          inject: [EnvService],
          useFactory: (env: EnvService) => ({
            // multer's own disk storage, via `dest`. Disk rather than memory
            // because `upload.max_video_bytes` defaults to 512 MB.
            dest: env.get('MEDIA_TMP_DIR') || tmpdir(),
            limits: { fileSize: UPLOAD_HARD_CEILING_BYTES, files: UPLOAD_MAX_FILES },
          }),
        }),
        ...(options.processors ? [BullModule.registerQueue({ name: MEDIA_QUEUE })] : []),
      ],
      controllers: [MediaController, GalleryController, AdminMediaController],
      providers: [
        MediaStore,
        MediaOwnerRegistry,
        MediaPublicationService,
        MediaEvents,
        MediaService,
        GalleryService,
        TranscodeService,
        // Registers itself into `DataRightsRegistry` in its own `onModuleInit` —
        // the contributor pattern, so nothing has to know it exists. A module holding personal data
        // that is absent from a composition root is a module whose rows survive
        // an erasure, silently — see `api-worker.module.ts`.
        MediaDataRightsContributor,
        { provide: MODERATION_PIPELINE, useClass: RulesOnlyModerationPass },
        // The pipeline asks one question of the store and gets one answer, so
        // it cannot end up deciding from an uploader's history.
        { provide: REJECTED_HASH_LOOKUP, useExisting: MediaStore },
        // The only read another module gets: a count and a list of ids. P18's
        // completion engine asks whether a profile has a photo, and its value
        // validator asks whether a photo-prompt answer is the answerer's own.
        { provide: MEDIA_LOOKUP, useExisting: MediaStore },
        { provide: VIDEO_PROBE, useClass: FfprobeVideoProbe },
        { provide: VIDEO_TRANSCODER, useClass: FfmpegVideoTranscoder },
        ...(options.processors ? PROCESSORS : []),
      ],
      exports: [MediaOwnerRegistry, MEDIA_LOOKUP],
    };
  }
}
