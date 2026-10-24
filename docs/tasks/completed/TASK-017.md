- [x] TASK-017 · 2026-09-08 · MED-1 · 58 files (contracts, `packages/config` env, `infra/storage`, `modules/content/media`, migration, Dockerfile, docs) · unit 2434/2434 (1 skipped: real ffmpeg absent locally) · integration 276/276 (16 files; 20 new for media) · coverage 91.25% statements / 81.2% branches · `docker build --target api-worker` verified ffmpeg 5.1.9 present and running as `node`

  **Prompt:** P17 · **Commits:** `06fc9a9` chore(deps): the three compatible upgrades pnpm outdated reported, `391e15f` feat(contracts,infra): the media vocabulary, its config keys and object copy, `a7f2fea` feat(content): the media pipeline, galleries and the moderation seam, `b69eabb` test(content): the five P17 acceptance criteria and the module around them, plus the docs commit below.

  **What shipped**

  `modules/content` opened with one slice: the `MED-1` media pipeline. One upload
  path that is safe by construction, one gallery read surface (browse, full-screen,
  popular photos, slideshow, reorder), one moderation seam P85 fills with AI
  detectors, and one deletion path that reaches object storage in both buckets.
  Video is accepted in `api-core` and transcoded in `api-worker`, which is now the
  only image with ffmpeg.

  **Files touched**

  - `packages/contracts/src/`: **new** `media.ts`; edits to `config-keys.ts`
    (eleven `media.*` keys plus `moderation.media_review_required`; `image/heic`
    removed from `upload.allowed_image_mime_types`), `domain-events.ts`
    (`media.updated`, `media.reported`), `index.ts`
  - `packages/contracts/test/media.test.ts` — **new**
  - `packages/config/src/env.schema.ts` — **new** `mediaEnv` group
    (`FFMPEG_PATH`, `FFPROBE_PATH`, `MEDIA_TMP_DIR`), added to `apiEnvSchema` and
    `apiWorkerEnvSchema`; `apps/api/.env.example` documents it
  - `apps/api/src/infra/storage/storage.service.ts` — `copyObject`,
    `getObjectToFile`, `putObjectFromFile`; `test/infra/storage.test.ts` covers
    all three (and they were round-tripped against local MinIO by hand, since
    the media integration suite only reaches PostgreSQL)
  - `apps/api/src/migrations/1789001000000-CreateMediaTables.ts` — `media`,
    `media_reports`, six indexes, five constraints
  - `apps/api/src/modules/content/`: `content.module.ts` and `media/` — the
    ingest (`media.service.ts`, `media-file.ts`, `image-pipeline.ts`,
    `storage-keys.ts`), delivery (`publication.service.ts`), reads
    (`gallery.service.ts`), moderation (`moderation/`), ownership (`owners/`),
    video (`transcode/`), data (`media.store.ts`, `entities/`), rights and events,
    three controllers, DTOs, `README.md`
  - `apps/api/src/`: `app.module.ts`, `api-worker.module.ts`,
    `infra/database/entity-registry.ts`, `vitest.config.ts` (content leaves the
    coverage exclusion list)
  - `apps/api/test/modules/content/`: eight suites plus `support/fakes.ts`;
    `test/integration/media.integration.test.ts`; `test/admin-routes.e2e.test.ts`
    and `test/infra/dockerfiles.test.ts` updated
  - `infra/docker/api.Dockerfile`, `infra/docker/images.json` — ffmpeg in the
    `api-worker` target only
  - `docs/adr/ADR-024-media-pipeline-and-moderation.md` (**new**),
    `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 questions 44–47 and §12.1
    rows 44–47

  **Verification**

  ```
  pnpm lint       → 10 tasks successful (oxlint: 0 warnings, 0 errors on 596 files)
  pnpm typecheck  → 12 tasks successful
  pnpm test       → 12 tasks successful; @jeiger/api 2434 passed | 1 skipped
  pnpm --filter api test:integration
                  → 16 files, 276 passed (real PostgreSQL/Redis/Cassandra/OpenSearch);
                    media.integration.test.ts is 20 of them
  pnpm --filter api test:cov
                  → Statements 91.25%, Branches 81.2%, Functions 92.98%,
                    Lines 92.69% — floor 80% on all four
                    modules/content/media: 91.52% statements / 81.25% branches
  docker build -f infra/docker/api.Dockerfile --target api-worker
                  → built; `id -un` → node; ffmpeg/ffprobe 5.1.9-0+deb12u1
  docker build --target api-core → no ffmpeg (correct)
  ```

  The five acceptance criteria, each with the file that proves it:

  | Criterion                                  | Where                                                                                                        |
  | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
  | disguised `.png` containing PHP → rejected | `upload-safety.test.ts` — 415, and `storage.objects.size === 0`                                              |
  | image bomb → rejected                      | `upload-safety.test.ts` — a real 144 MP/400 kB PNG against the catalogued `upload.max_image_pixels`          |
  | EXIF GPS removed                           | `upload-safety.test.ts` — every variant re-read with sharp; the private original still carries it            |
  | signed URL expires                         | `publication.test.ts` — the config TTL, and `MAX_SIGNED_URL_TTL_SECONDS` against the **real** presigner      |
  | transcode job produces MP4 + poster        | `transcode.test.ts` — fake ports for the job's logic, real ffmpeg for the argument lists (`describe.skipIf`) |

  **Notes for the next session**

  - **The integration suite found a real bug the unit fakes could not.** The
    insert serialised its `MAX(position)` read with `SELECT … FOR UPDATE`, and
    PostgreSQL rejects that alongside an aggregate outright ("FOR UPDATE is not
    allowed with aggregate functions"). It is now a transaction-scoped advisory
    lock keyed on `(owner_type, owner_id)`, which is better regardless: a row
    lock locks _rows_, and an empty gallery has none — so the first two uploads
    to a new business would have raced under the original design too.
  - **`image/heic` left the allow-list.** The libvips `sharp` ships decodes AVIF
    but not HEIC (h265 is not distributable), so a deployment accepting it would
    415 every iPhone upload the list promised to take. `image/gif` replaces it.
    ADR-024 §3 records what enabling HEIC costs.
  - **One Dockerfile invariant was relaxed, deliberately.**
    `dockerfiles.test.ts` banned `USER root` outright; installing ffmpeg needs it.
    The assertion now says what the invariant actually is — every `USER root`
    must be undone by a later `USER node`, and the last `USER` in the file must
    be `node` — because the property the images need is that none of them
    _starts_ as root, and the blanket ban would have forced either shipping the
    codecs in all four images or duplicating the whole runtime stage.
  - **`multer` is not a direct dependency.** `@nestjs/platform-express` owns it,
    and `MulterModule.registerAsync` supplies `dest` and the hard `fileSize`
    ceiling from `EnvService` — a decorator cannot read an environment. Nest
    merges module options with `FileInterceptor`'s local ones, which is why the
    controller passes none. `@types/multer` was installed and then removed:
    `MultipartFile` in `media.service.ts` carries `path` and `size` and
    deliberately not `originalname` or `mimetype`, so "never the extension or the
    declared type" is a property of the type rather than a convention.
  - **Four PRD §12 questions were raised rather than answered** (44–47: the label
    vocabulary, the popular-photo ranking weights, whether profile media is ever
    public, and the default moderation posture). Every working answer is one
    config row from whatever is decided.
  - **P18 replaces `ProfileMediaOwnerContributor`.** Its `isVisible` currently
    answers "the owner and nobody else", because P18 owns profile privacy and a
    guess here would write that policy in the wrong module.
  - **P19/P20/P22/P42/P43 each register a `MediaOwnerContributor`** in their own
    `onModuleInit`. An owner type nobody claims denies every write, so forgetting
    it is a 403 rather than an open door — but it is also why uploading to a
    business is a 403 today.
  - **`pnpm format:check` was already failing before this task and still is.**
    The files P14 recorded as unformatted are unchanged, and `Completed_Tasks.md`
    itself is one of them — reformatting it would be a whole-file diff unrelated
    to this task. Every _code_ file this task touched is Prettier-clean, checked
    explicitly; `docs/adr/README.md` needed a re-alignment after the ADR-024 row
    was added, and got one.
  - **One repo-wide `pnpm test` run had `@jeiger/ui` fail with 9 errors under
    parallel load**; it passes alone and on a re-run of the full graph. A flake,
    not a regression — noted in case it recurs.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
    succeeds. Unchanged since TASK-001.
