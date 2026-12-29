/**
 * `modules/content` — reviews, media, collections and Q&A (PDD §4, `REV-*`,
 * `MED-*`, `COL-*`, `QA-*`).
 *
 * **Opened by P17 with one slice: the media pipeline (`MED-1`).** P22 added
 * collections (`COL-1`) and reviews (`REV-1`); P85 replaces the moderation pass
 * with AI detectors and builds `REV-2`'s recommendation, and P83 owns `QA-*`.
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
 * P22 gives it a second reason of the same shape: **`ContentSubjectRegistry`**,
 * which every module owning a reviewable or savable entity registers into.
 *
 * Ten things are exported and no more, and every one of them is a narrow port
 * or a registry — never a store or a service:
 *
 * | Export | Asked by | Answers |
 * | --- | --- | --- |
 * | `MediaOwnerRegistry` | the module that owns a gallery | who may upload, who may look |
 * | `MEDIA_LOOKUP` | P18, P20 | how many media an entity has, and which ids |
 * | `MEDIA_CARDS` | P23 | the renderable, approved-only view of several items |
 * | `MEDIA_PIXELS` | P84c | one derived variant's **bytes**, for a vision call |
 * | `ContentSubjectRegistry` | the module that owns a reviewable entity | is it visible, may this person act as its owner |
 * | `REVIEW_AGGREGATE_LOOKUP` | P21's search contributors | the rating a card shows, threshold applied |
 * | `REVIEW_EXCERPTS` | P84b's business digest | published review text, with no author in any form |
 * | `CONTENT_QUICK_ACTIONS` | P20's card actions | save this, rate this |
 * | `MEDIA_EVIDENCE` | P70's review queue | one item's owner and state, and a signed URL |
 * | `WISHLIST_GIFTS` | P76, P84a | what a public wishlist holds |
 *
 * A module that wants to *attach* media, *write* a review or *edit* a
 * collection does it over HTTP, never by injecting a service from here.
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
 * It takes `inject: [EnvService]` and **no `imports`**, which is the convention
 * `DatabaseModule`, `QueueModule` and `LoggingModule` already follow: every env
 * module is `@Global()`, so the provider resolves without naming one.
 *
 * NAMING ONE IS A BUG, and P38 found it by giving each deployable exactly the
 * environment its own schema declares. `imports: [EnvModule]` here pulled
 * `api-core`'s `ConfigModule.forRoot(apiEnvSchema)` into the graph of every
 * process that imports this module — `api-worker` and `indexer` among them — so
 * both refused to boot demanding `COLYSEUS_URL` and `MAPS_PROVIDER`, which
 * `apiWorkerEnvSchema` and `indexerEnvSchema` deliberately do not have. It went
 * unnoticed because `docker-compose.apps.yml` hands every API-family container
 * the full `api-core` environment, which masks the difference exactly.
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

import { EnvService } from '../../env/env.service.js';
import { AdminMediaController } from './media/admin-media.controller.js';
import { MediaReportRow } from './media/entities/media-report.entity.js';
import { MediaRow } from './media/entities/media.entity.js';
import { GalleryController } from './media/gallery.controller.js';
import { GalleryService } from './media/gallery.service.js';
import { MediaController } from './media/media.controller.js';
import { MediaDataRightsContributor } from './media/media-data-rights.contributor.js';
import { MEDIA_CARDS } from './media/media-cards.port.js';
import { MEDIA_EVIDENCE } from './media/media-evidence.port.js';
import { MEDIA_PIXELS } from './media/media-pixels.port.js';
import { MEDIA_LOOKUP } from './media/media-lookup.port.js';
import { MediaEvents } from './media/media.events.js';
import { MediaService } from './media/media.service.js';
import { MediaStore } from './media/media.store.js';
import {
  MEDIA_QUEUE,
  UPLOAD_HARD_CEILING_BYTES,
  UPLOAD_MAX_FILES,
} from './media/media.constants.js';
import { MediaDetectorPass } from './media/moderation/media-detector.pass.js';
import { MODERATION_PIPELINE } from './media/moderation/moderation.tokens.js';
import { PERCEPTUAL_MATCH_LOOKUP } from './media/moderation/perceptual-match.port.js';
import {
  REJECTED_HASH_LOOKUP,
  RulesOnlyModerationPass,
} from './media/moderation/rules-only.pass.js';
import { MediaOwnerRegistry } from './media/owners/media-owner.registry.js';
import { MediaPublicationService } from './media/publication.service.js';
import { AdminCollectionsController } from './collections/admin-collections.controller.js';
import { CollectionDataRightsContributor } from './collections/collection-data-rights.contributor.js';
import { CollectionDefaultsService } from './collections/collection-defaults.service.js';
import { CollectionEvents } from './collections/collection.events.js';
import { CollectionService } from './collections/collection.service.js';
import { CollectionStore } from './collections/collection.store.js';
import { CollectionsController } from './collections/collections.controller.js';
import { CollectionEditorialSlotRow } from './collections/entities/collection-editorial-slot.entity.js';
import { CollectionItemRow } from './collections/entities/collection-item.entity.js';
import {
  CollectionCollaboratorRow,
  CollectionFollowRow,
} from './collections/entities/collection-membership.entity.js';
import { CollectionReportRow } from './collections/entities/collection-report.entity.js';
import { CollectionRow } from './collections/entities/collection.entity.js';
import { CONTENT_QUICK_ACTIONS } from './quick-actions.port.js';
import { WISHLIST_GIFTS } from './collections/wishlist-gifts.port.js';
import { WishlistGiftsService } from './collections/wishlist-gifts.service.js';
import { QuickActionsService } from './quick-actions.service.js';
import { AdminReviewsController } from './reviews/admin-reviews.controller.js';
import { ReviewAggregateRow } from './reviews/entities/review-aggregate.entity.js';
import { ReviewReportRow } from './reviews/entities/review-report.entity.js';
import {
  ReviewFeedbackRow,
  ReviewReplyRow,
  ReviewVoteRow,
} from './reviews/entities/review-thread.entity.js';
import { ReviewRow } from './reviews/entities/review.entity.js';
import { REVIEW_AGGREGATE_LOOKUP } from './reviews/review-aggregate.port.js';
import { REVIEW_EXCERPTS } from './reviews/review-excerpts.port.js';
import { ReviewExcerptsSource } from './reviews/review-excerpts.source.js';
import { ReviewOfTheDayRow } from './reviews/entities/review-of-the-day.entity.js';
import { ReviewOfTheDayService } from './reviews/recognition/review-of-the-day.service.js';
import { ReviewRecognitionService } from './reviews/recognition/review-recognition.service.js';
import { ReviewRecommendationService } from './reviews/recognition/review-recommendation.service.js';
import { ReviewVerificationRegistry } from './reviews/review-verification.registry.js';
import { ReviewAggregateService } from './reviews/review-aggregate.service.js';
import { ReviewDataRightsContributor } from './reviews/review-data-rights.contributor.js';
import { AdminQaController } from './qa/admin-qa.controller.js';
import {
  ProductCommentLikeRow,
  ProductCommentRow,
} from './product-comments/entities/product-comment.entity.js';
import { AdminProductCommentsController } from './product-comments/admin-product-comments.controller.js';
import { ProductCommentDataRightsContributor } from './product-comments/product-comment-data-rights.contributor.js';
import { ProductCommentEnforcementListener } from './product-comments/product-comment-enforcement.listener.js';
import { ProductCommentStore } from './product-comments/product-comment.store.js';
import {
  ProductCommentController,
  ProductCommentsController,
} from './product-comments/product-comments.controller.js';
import { ProductComments } from './product-comments/product-comments.service.js';
import { CanvaController } from './canva/canva.controller.js';
import { CanvaDataRightsContributor } from './canva/canva-data-rights.contributor.js';
import { CanvaConnectionRow, CanvaDesignRow } from './canva/canva.entities.js';
import { CANVA_FETCH, CanvaHttp } from './canva/canva-http.js';
import { CanvaService } from './canva/canva.service.js';
import { GreetingCardDataRightsContributor } from './greeting-cards/greeting-card-data-rights.contributor.js';
import { GreetingCardRow } from './greeting-cards/greeting-card.entity.js';
import { GreetingCardService } from './greeting-cards/greeting-card.service.js';
import { GreetingCardsController } from './greeting-cards/greeting-cards.controller.js';
import {
  BusinessAnswerRow,
  BusinessAnswerVoteRow,
  BusinessQuestionFollowRow,
  BusinessQuestionRow,
} from './qa/entities/qa.entity.js';
import { QaController } from './qa/qa.controller.js';
import { QaDataRightsContributor } from './qa/qa-data-rights.contributor.js';
import { QaEnforcementListener } from './qa/qa-enforcement.listener.js';
import { QaPresenter } from './qa/qa.presenter.js';
import { QaRagService } from './qa/qa-rag.service.js';
import { QaService } from './qa/qa.service.js';
import { QaStore } from './qa/qa.store.js';
import { QaThreadController } from './qa/qa-thread.controller.js';
import { ReviewMediaOwnerContributor } from './reviews/review-media-owner.contributor.js';
import { ReviewEvents } from './reviews/review.events.js';
import { ReviewService } from './reviews/review.service.js';
import { ReviewStore } from './reviews/review.store.js';
import { ReviewReplyDraftService } from './reviews/review-reply-draft.service.js';
import { ReviewsController } from './reviews/reviews.controller.js';
import { ContentSubjectRegistry } from './subjects/content-subject.registry.js';
import { MediaProcessor } from './media/transcode/media.processor.js';
import { TranscodeService } from './media/transcode/transcode.service.js';
import {
  AUDIO_PROBE,
  AUDIO_TRANSCODER,
  VIDEO_PROBE,
  VIDEO_TRANSCODER,
} from './media/transcode/transcode.tokens.js';
import { FfmpegAudioTranscoder, FfprobeAudioProbe } from './media/transcode/audio.transcoder.js';
import { FfprobeVideoProbe } from './media/transcode/video.probe.js';
import { FfmpegVideoTranscoder } from './media/transcode/video.transcoder.js';
import { MediaStagingSeedContributor } from './media/staging-seed.contributor.js';
import { ContentAnalyticsSource } from './analytics/content-analytics.source.js';
import { ReviewDatasetSource } from './reviews/review-dataset.source.js';
import { ReviewerAudienceRules } from './reviews/reviewer-audience-rules.js';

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
        TypeOrmModule.forFeature([
          MediaRow,
          MediaReportRow,
          CollectionRow,
          CollectionItemRow,
          CollectionCollaboratorRow,
          CollectionFollowRow,
          CollectionReportRow,
          CollectionEditorialSlotRow,
          ReviewRow,
          ReviewReplyRow,
          ReviewVoteRow,
          ReviewFeedbackRow,
          ReviewReportRow,
          ReviewAggregateRow,
          ReviewOfTheDayRow,
          BusinessQuestionRow,
          BusinessAnswerRow,
          BusinessAnswerVoteRow,
          BusinessQuestionFollowRow,
          // TASK-132 · `HOME-9`.
          ProductCommentRow,
          // TASK-177 · `EVT-18`.
          CanvaConnectionRow,
          CanvaDesignRow,
          // TASK-176 · `EVT-17`.
          GreetingCardRow,
          ProductCommentLikeRow,
        ]),
        MulterModule.registerAsync({
          inject: [EnvService],
          useFactory: (env: EnvService) => ({
            // multer's own disk storage, via `dest`. Disk rather than memory
            // because `upload.max_video_bytes` defaults to 512 MB.
            //
            // `optional`, not `get`: `mediaEnv` is deliberately absent from
            // `indexerEnvSchema` and `workerEnvSchema` — the schema's own note
            // says only `api-worker` spawns ffmpeg — and `EnvService.get` is
            // `getOrThrow`, so the `indexer` process died building this module
            // with `Configuration key "MEDIA_TMP_DIR" does not exist`. It is a
            // variable that may legitimately not be configured in a process
            // that uploads nothing, and these multer options are inert there.
            //
            // Found by P38 for the same reason the `imports` line above was:
            // the Helm chart gives each deployable exactly its own schema, and
            // `docker-compose.apps.yml` gives all of them `api-core`'s.
            dest: env.optional('MEDIA_TMP_DIR') || tmpdir(),
            limits: { fileSize: UPLOAD_HARD_CEILING_BYTES, files: UPLOAD_MAX_FILES },
          }),
        }),
        ...(options.processors ? [BullModule.registerQueue({ name: MEDIA_QUEUE })] : []),
      ],
      controllers: [
        MediaController,
        GalleryController,
        AdminMediaController,
        CollectionsController,
        AdminCollectionsController,
        ReviewsController,
        AdminReviewsController,
        /*
         * P83a · `QA-1`. `QaController` registers `businesses/:p/qa`, which
         * `BusinessesController` — declared first, in `BusinessModule` — does
         * not have in any shape; `route-shadowing.e2e.test.ts` is what keeps
         * that true as either grows.
         */
        QaController,
        QaThreadController,
        AdminQaController,
        /*
         * TASK-132 · `HOME-9`. `products/:productId/comments` is a shape no
         * `modules/business` controller registers, and a comment's own routes
         * hang off `product-comments/` — `route-shadowing.e2e.test.ts` holds both.
         */
        ProductCommentsController,
        // TASK-177 · `EVT-18`: Design with Canva.
        CanvaController,
        // TASK-176 · `EVT-17`: greeting cards.
        GreetingCardsController,
        ProductCommentController,
        AdminProductCommentsController,
      ],
      providers: [
        // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
        ContentAnalyticsSource,
        // P106d · `MON-3`: published review ratings, offered to the data licensing catalogue.
        ReviewDatasetSource,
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
        // P41 · TASK-041a. The `media` rows the staging product fixture points at.
        // Here rather than in `business`, because `media` is this module's table.
        MediaStagingSeedContributor,
        /*
         * P85a · `MED-1`. The rebind `moderation.tokens.ts` was made a token
         * for: "P85 replaces the implementation, and every caller must keep
         * injecting the same thing."
         *
         * `RulesOnlyModerationPass` is still a provider and still runs — the
         * detector pass composes it rather than replacing it, because a model
         * is the wrong tool for "these are the bytes we banned last week".
         */
        RulesOnlyModerationPass,
        { provide: MODERATION_PIPELINE, useClass: MediaDetectorPass },
        // The pipeline asks one question of the store and gets one answer, so
        // it cannot end up deciding from an uploader's history.
        { provide: REJECTED_HASH_LOOKUP, useExisting: MediaStore },
        // P85a: and one more — "has a different account uploaded this exact
        // picture?" `perceptual-match.port.ts` says why the answer is a
        // boolean rather than the row that matched.
        { provide: PERCEPTUAL_MATCH_LOOKUP, useExisting: MediaStore },
        // The only read another module gets: a count and a list of ids. P18's
        // completion engine asks whether a profile has a photo, and its value
        // validator asks whether a photo-prompt answer is the answerer's own.
        { provide: MEDIA_LOOKUP, useExisting: MediaStore },
        /*
         * P23 · `HOME-2`. Separate from `MEDIA_LOOKUP` because minting a URL is
         * `MediaPublicationService`'s decision — CDN for a published item, a
         * short-TTL signed URL otherwise — and `MediaStore` is deliberately
         * below that rule. `media-cards.port.ts` records the argument.
         */
        { provide: MEDIA_CARDS, useExisting: GalleryService },
        // P70 · `VER-1`. A reviewer is shown a selfie and the profile's photos,
        // pending included, always signed. `media-evidence.port.ts` says why
        // neither port above could answer it.
        { provide: MEDIA_EVIDENCE, useExisting: GalleryService },
        // P84c · `PROF-4`, `AI-1`. The bytes of a derived image variant, for a
        // vision call. `media-pixels.port.ts` says why a URL handed to a vendor
        // would be the wrong answer and why `original_key` never leaves here.
        { provide: MEDIA_PIXELS, useExisting: GalleryService },
        { provide: VIDEO_PROBE, useClass: FfprobeVideoProbe },
        { provide: VIDEO_TRANSCODER, useClass: FfmpegVideoTranscoder },
        // P71 · `SOC-2`: voice notes.
        { provide: AUDIO_PROBE, useClass: FfprobeAudioProbe },
        { provide: AUDIO_TRANSCODER, useClass: FfmpegAudioTranscoder },

        // P22 · `COL-1`, `REV-1`.
        ContentSubjectRegistry,
        CollectionStore,
        CollectionEvents,
        CollectionService,
        // Carries `@OnDomainEvent('user.registered')`. Present in every process
        // that runs the graph, which is what makes the two default collections
        // exist for an account that never opens the tab.
        CollectionDefaultsService,
        CollectionDataRightsContributor,
        ReviewStore,
        // P101g · `ADS-3`: the `reviewers` audience rule, answered for one viewer at a serve.
        ReviewerAudienceRules,
        ReviewEvents,
        ReviewAggregateService,
        ReviewService,
        // TASK-333 · a draft for the reply box; it posts nothing.
        ReviewReplyDraftService,
        ReviewDataRightsContributor,
        /*
         * P85c · `REV-2`, `REV-3`. Three services, all in every process that
         * runs the graph rather than in `ContentJobsModule`:
         * `ReviewRecommendationService` is called by `ReviewService.write`,
         * `ReviewOfTheDayService.today` answers a public route, and
         * `ReviewRecognitionService` is here so the worker's module can inject
         * it without a second `ContentModule` instance (the P64 lesson that
         * `test/composition-roots.test.ts` exists for). Only the `@Processor()`
         * is worker-only.
         */
        ReviewRecommendationService,
        // TASK-241g · `REV-4`: where `restaurant` says who verifiably booked a place.
        ReviewVerificationRegistry,
        ReviewRecognitionService,
        ReviewOfTheDayService,
        // P83a · `QA-1`. `QaEnforcementListener` carries
        // `@OnDomainEvent('trust.action')` and is the *only* way a reported Q&A
        // post comes down — there is no business-side queue (PRD §12 q558) — so
        // a composition root that runs the bus must have it.
        QaStore,
        QaPresenter,
        QaService,
        QaRagService,
        QaDataRightsContributor,
        QaEnforcementListener,
        // TASK-132 · `HOME-9`: product comments. The listener carries
        // `@OnDomainEvent('trust.action')` and is how a reported comment comes
        // down; the contributor answers `AUTH-6` for the rows.
        ProductCommentStore,
        ProductComments,
        ProductCommentDataRightsContributor,
        { provide: CANVA_FETCH, useValue: globalThis.fetch.bind(globalThis) },
        CanvaHttp,
        CanvaService,
        CanvaDataRightsContributor,
        GreetingCardService,
        GreetingCardDataRightsContributor,
        ProductCommentEnforcementListener,
        // Claims `MEDIA_OWNER_TYPES`' `review`, which has denied every upload
        // since P17 because nobody had.
        ReviewMediaOwnerContributor,
        QuickActionsService,
        { provide: REVIEW_AGGREGATE_LOOKUP, useExisting: ReviewAggregateService },
        // P84b · `AI-1`: the words, for the business digest. Its own class
        // rather than a second binding of `ReviewStore` — see the port.
        ReviewExcerptsSource,
        { provide: REVIEW_EXCERPTS, useExisting: ReviewExcerptsSource },
        { provide: CONTENT_QUICK_ACTIONS, useExisting: QuickActionsService },
        // P76 · `COL-2`: who a shared Wishlist item would be a gift to.
        WishlistGiftsService,
        { provide: WISHLIST_GIFTS, useExisting: WishlistGiftsService },

        ...(options.processors ? PROCESSORS : []),
      ],
      exports: [
        MediaOwnerRegistry,
        MEDIA_LOOKUP,
        MEDIA_CARDS,
        MEDIA_EVIDENCE,
        MEDIA_PIXELS,
        // P22's two seams. `ContentSubjectRegistry` is the one every module
        // that owns a reviewable or savable entity registers into; the other
        // two are narrow read/write ports, the `MEDIA_LOOKUP` shape. Nothing
        // else leaves this module — a module that wants to *write* a review
        // does it over HTTP.
        ContentSubjectRegistry,
        // TASK-241g: the verified-booking source registers here.
        ReviewVerificationRegistry,
        REVIEW_AGGREGATE_LOOKUP,
        REVIEW_EXCERPTS,
        CONTENT_QUICK_ACTIONS,
        WISHLIST_GIFTS,
        /*
         * P85c. The two exceptions to "never a store or a service", and they
         * leave this module for exactly one consumer: `ContentJobsModule`,
         * which `api-worker` alone imports and which cannot inject a provider
         * a `@Global()` module does not export. `GroupModule` exports
         * `OrganizerReputationService` for `GroupJobsModule` on the same terms.
         * No *module* may inject either — the rule above still holds for
         * everything that is not this repository's own worker split, and
         * `test/composition-roots.test.ts` is what made these two necessary.
         */
        ReviewRecognitionService,
        ReviewOfTheDayService,
      ],
    };
  }
}
