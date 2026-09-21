/**
 * `PROF-4`'s third half: AI profile guidance, photo feedback and Best Photo
 * (P84c · `AI-1`; feature map §2, §33; ADR-098).
 *
 * P18 built the completion percentage and the preview and left this. Feature
 * map §2 gives all three one row — "Best Photo / AI Photo Feedback / AI Profile
 * Guidance | Get suggestions" — and §29's matrix sells them as one cell,
 * `photo.insights`, which is why they are one folder, one flag and one
 * capability rather than three of each.
 *
 * ## It is P84a's shape, and the subject is the person asking
 *
 * Somebody presses a button and waits, so both calls are synchronous with a
 * caller-side bound (ADR-096 §1) and neither is a job. What none of the seven
 * features before them had is that **the subject is the reader**: `gift-ai.ts`
 * had to be careful because the recipient never asked, and here the person
 * whose bio and photographs go to a vendor is the person who pressed the
 * button.
 *
 * That is not a licence to send everything they wrote.
 * `SENSITIVE_PROFILE_FIELD_KEYS` — ethnicity, orientation, religion, political
 * views — are answers a profile hides by default because of what disclosing
 * them costs, and "advise me on my profile" is not consent to send them
 * somewhere else. So the guidance prompt is shown, for every catalogue field,
 * its **key, its label and whether it is answered** — and no answer's value.
 * The one free-text value that does travel is the bio, which is the thing being
 * advised on and is already public on the profile.
 *
 * Nothing else about the person travels either: no display name, no birthdate,
 * no location, no account id. `provider.lastPrompt` assertions in the tests are
 * what keep that true.
 *
 * ## Both pick from a list, and neither writes
 *
 * ADR-096 §4 and §6. Guidance names an **area** — the completion engine's own
 * element keys, which are stable words — and a tip about an area nobody offered
 * is dropped. Photo feedback names an **image** by the tag `imageTag` gave it,
 * in the order the images were sent.
 *
 * Best Photo answers *which* photo and stops. There is no "primary photo"
 * column on `media` or on `profiles` for it to set, and adding one so that a
 * suggestion could apply itself would make a machine's opinion part of the
 * profile's state; the owner reorders their own gallery through the route that
 * already has the rules.
 *
 * ## `photo.insights` is a boolean, so every failure is `available: false`
 *
 * `RequiresGuard` spends nothing for a boolean capability, so there is no
 * receipt a throw would have to hand back — the `gift.send` arrangement, and
 * the opposite of `event.ai_generate`'s. The engine call therefore leaves
 * `consume` alone: the prompt row names `photo.insights` too, and asking
 * `can()` a second time for a boolean costs a cached read and refuses in
 * exactly the same places.
 *
 * ## The flag is asked by `can()` and not by this service
 *
 * `ai_photo_feedback` is the **only** AI flag with a real `gates` list
 * (`['photo.insights']`), so `@Requires('photo.insights')` runs it at PDD §6
 * step 1 and there is no `FlagsService.isOn()` here — the `ai_business_qa`
 * arrangement P82b wrote is for flags that gate nothing, and this one does.
 * That is also where **cohorts** come from: `beta` plus `targeting.cohort` is
 * the flag system's own invite-list (ADR-015), so "cohorts" in `PROF-4` needed
 * no code at all, only a flag state an administrator sets.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  PHOTO_INSIGHTS_UNAVAILABLE,
  PROFILE_GUIDANCE_UNAVAILABLE,
  imageTag,
  parsePhotoInsights,
  parseProfileGuidance,
  type AiCandidate,
  type PhotoCandidate,
  type PhotoInsights,
  type ProfileGuidance,
  type ProfileGuidanceArea,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { MEDIA_PIXELS, type MediaPixelsPort } from '../../content/media/media-pixels.port.js';
import {
  CATALOGUE_ELEMENT_PREFIX,
  COMPLETION_ELEMENTS,
} from '../completion/profile-completion.service.js';
import { ProfileFieldService } from '../fields/profile-field.service.js';
import { PROFILE_OWNER_TYPE } from '../media/profile-media-owner.contributor.js';
import { ProfileService, type ProfileActor } from '../profile.service.js';
import { ProfileStore } from '../profile.store.js';

/**
 * Engineering bounds, not product rules — the distinction the module README
 * draws between a cache TTL and a `profile.*` config row.
 *
 * A thousand pixels is more than any vendor's vision tier reads at full detail
 * and enough for "is this photograph well lit and in focus"; four megabytes is
 * a ceiling on one worker's heap, well above any variant the ladder produces.
 */
const PHOTO_MAX_WIDTH = 1_024;
const PHOTO_MAX_BYTES = 4 * 1_024 * 1_024;

/** What a caller has: a principal, and the country the edge supplied. */
export type InsightsActor = ProfileActor;

/** The names a surface renders beside a tip. Never the model's wording. */
const UNIFIED_LABELS: Readonly<Record<string, string>> = {
  [COMPLETION_ELEMENTS.displayName]: 'Display name',
  [COMPLETION_ELEMENTS.bio]: 'Bio',
  [COMPLETION_ELEMENTS.homeLocation]: 'Home location',
  [COMPLETION_ELEMENTS.language]: 'Language',
  [COMPLETION_ELEMENTS.photo]: 'Photos',
};

@Injectable()
export class ProfileInsightsService {
  private readonly logger = new Logger(ProfileInsightsService.name);

  constructor(
    private readonly profiles: ProfileService,
    private readonly store: ProfileStore,
    private readonly fields: ProfileFieldService,
    private readonly config: ConfigStore,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
    @Optional() @Inject(MEDIA_PIXELS) private readonly pixels: MediaPixelsPort | null = null,
  ) {}

  /**
   * Advice on this account's own profile.
   *
   * Every refusal — AI off, no registered prompt, `can()` said no inside the
   * engine, too slow, prose instead of JSON, every area invented — is
   * `available: false`. See the header for why that and not a throw.
   */
  async guidance(actor: InsightsActor): Promise<ProfileGuidance> {
    if (this.ai === null || !(await this.ai.isEnabled())) return PROFILE_GUIDANCE_UNAVAILABLE;

    const [promptKey, timeoutMs] = await Promise.all([
      this.config.get('profile.guidance_prompt_key'),
      this.config.get('profile.guidance_timeout_ms'),
    ]);

    const [profile, completion, offered] = await Promise.all([
      this.store.find(actor.userId),
      this.profiles.recompute(actor),
      this.fields.forCountry(actor.country),
    ]);

    const labels = new Map<string, string>(Object.entries(UNIFIED_LABELS));
    for (const field of offered) {
      labels.set(`${CATALOGUE_ELEMENT_PREFIX}${field.key}`, field.label);
    }

    const areas: AiCandidate<ProfileGuidanceArea>[] = completion.elements.map((element) => ({
      // The element key *is* the tag: `bio`, `photo`, `field.interests` are
      // short stable words a model reproduces exactly, which is what a tag is
      // for. The planner's `organizer` party, generalised.
      tag: element.key,
      value: { area: element.key, label: labels.get(element.key) ?? element.key },
    }));

    // Keys, labels and whether each is answered — never an answer. The header
    // says why: a hidden-by-default field's *value* is not something "advise me
    // on my profile" consents to sending anywhere.
    const areaLines = completion.elements
      .map((element) => {
        const label = labels.get(element.key) ?? element.key;
        return `${element.key} (${label}): ${element.complete ? 'answered' : 'empty'}`;
      })
      .join('\n');

    const answer = await this.run(
      promptKey,
      {
        // The bio is the one free-text value that travels: it is what the
        // advice is about, and it is already public on the profile.
        bio: profile?.bio ?? '',
        completionPct: String(completion.pct),
        areas: areaLines,
        tipMax: String(areas.length),
      },
      { userId: actor.userId, ...(actor.country === undefined ? {} : { country: actor.country }) },
      timeoutMs,
    );
    if (answer === null) return PROFILE_GUIDANCE_UNAVAILABLE;

    const tips = parseProfileGuidance(answer, areas);
    if (tips === null) {
      // Never the completion itself: ADR-034 §9, and the same rule as every
      // other parser in this family.
      this.logger.debug(`profile guidance for ${actor.userId} produced nothing usable`);
      return PROFILE_GUIDANCE_UNAVAILABLE;
    }
    return { available: true, tips };
  }

  /**
   * What a model makes of this account's own photographs, and which one it
   * would lead with (`PROF-4`'s "Best Photo").
   *
   * The images are read through `MEDIA_PIXELS`, which filters to items this
   * account owns and hands over a derived variant rather than the original —
   * the original still carries its EXIF, and a profile photograph's EXIF can
   * hold the GPS fix of somebody's home.
   */
  async photoInsights(actor: InsightsActor): Promise<PhotoInsights> {
    if (this.ai === null || this.pixels === null || !(await this.ai.isEnabled())) {
      return PHOTO_INSIGHTS_UNAVAILABLE;
    }

    const [promptKey, timeoutMs, maxPhotos] = await Promise.all([
      this.config.get('profile.photo_insights_prompt_key'),
      this.config.get('profile.photo_insights_timeout_ms'),
      this.config.get(
        'profile.photo_insights_max',
        actor.country === undefined ? {} : { region: actor.country },
      ),
    ]);
    if (maxPhotos === 0) return PHOTO_INSIGHTS_UNAVAILABLE;

    /*
     * The cap is taken before the bytes are read, which means an item
     * `MEDIA_PIXELS` will not hand over — one moderation rejected, one still
     * being transcoded — costs a slot rather than being skipped over.
     *
     * Deliberate, and the alternative is worse in both directions: reading
     * every id's bytes and then capping makes the heap a function of how many
     * photographs somebody uploaded, and teaching the port the caller's cap
     * makes a storage read know about a vendor bill. `profileMediaIds` answers
     * ownership rather than visibility by design, so the caller is the only
     * place that could filter, and a profile album is a handful of items.
     */
    const ids = (await this.media.profileMediaIds(actor.userId)).slice(0, maxPhotos);
    // Refuse before spending, the rule every caller in this family applies: a
    // model asked to rank nothing answers something.
    if (ids.length === 0) return PHOTO_INSIGHTS_UNAVAILABLE;

    const bytes = await this.pixels.bytesFor(PROFILE_OWNER_TYPE, actor.userId, ids, {
      maxWidth: PHOTO_MAX_WIDTH,
      maxBytes: PHOTO_MAX_BYTES,
    });

    // Tag and send in **one** order. `AiVisionImage` carries no tag, so the
    // array's order is the only thing that ties `I2` in the prompt to the
    // second picture the model sees; building both from this one loop is what
    // makes that impossible to get wrong.
    const photos: AiCandidate<PhotoCandidate>[] = [];
    const images: { data: Buffer; mimeType: string }[] = [];
    for (const id of ids) {
      const pixels = bytes.get(id);
      if (pixels === undefined) continue;
      photos.push({ tag: imageTag(photos.length), value: { mediaId: id } });
      images.push({ data: pixels.data, mimeType: pixels.mimeType });
    }
    if (photos.length === 0) return PHOTO_INSIGHTS_UNAVAILABLE;

    const answer = await this.vision(
      promptKey,
      {
        tags: photos.map((photo) => photo.tag).join(', '),
        photoCount: String(photos.length),
      },
      images,
      { userId: actor.userId, ...(actor.country === undefined ? {} : { country: actor.country }) },
      timeoutMs,
    );
    if (answer === null) return PHOTO_INSIGHTS_UNAVAILABLE;

    const parsed = parsePhotoInsights(answer, photos);
    if (parsed === null) {
      this.logger.debug(`photo insights for ${actor.userId} produced nothing usable`);
      return PHOTO_INSIGHTS_UNAVAILABLE;
    }
    return { available: true, best: parsed.best, notes: parsed.notes };
  }

  /*
   * ----------------------------------------------------------------- engine
   */

  /**
   * The family's `run()` idiom, bound twice.
   *
   * `options.timeoutMs` abandons the *vendor* call; the outer race bounds the
   * four gates above it, which are a config read and two database reads a
   * vendor timeout does not reach. `run.catch()` before the race is what stops
   * a late refusal becoming an unhandled rejection.
   *
   * No `consume: false`: `photo.insights` is a boolean, so `RequiresGuard`
   * spent nothing and there is no receipt to hold. The `gift.send` comment,
   * and the inverse of the drafter's.
   */
  private async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    timeoutMs: number,
  ): Promise<string | null> {
    return this.bounded(
      (engine) => engine.run(promptKey, variables, context, { timeoutMs }),
      timeoutMs,
    );
  }

  private async vision(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    images: readonly { readonly data: Buffer; readonly mimeType: string }[],
    context: AiCallContext,
    timeoutMs: number,
  ): Promise<string | null> {
    return this.bounded(
      (engine) => engine.vision(promptKey, variables, images, context, { timeoutMs }),
      timeoutMs,
    );
  }

  private async bounded(
    call: (engine: AiEnginePort) => Promise<{ text: string }>,
    timeoutMs: number,
  ): Promise<string | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });

    const running = call(this.ai);
    running.catch(() => undefined);

    try {
      return await Promise.race([running.then((answer) => answer.text).catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
