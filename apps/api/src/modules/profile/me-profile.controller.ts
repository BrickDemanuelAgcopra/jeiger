/**
 * `/api/v1/me/profile` — the account's own profile (`PROF-1`, `PROF-2`,
 * `PROF-5`).
 *
 * **No `@Requires()` on any route here but the two AI ones**, and the reason is
 * the one `/media`, `/me/notifications` and `/me/mfa` give: `FEATURE_KEYS`
 * contains no key for *editing your own profile*, because feature map §29's
 * entitlement matrix does not sell it as a plan capability. Inventing one would
 * put a product decision in code that no document states. What *is* gated —
 * which fields exist, which are offered here, how many of each may be chosen —
 * is the `profile_fields` catalogue and the region rules, enforced in the
 * service.
 *
 * The exception is `PROF-4`'s AI half (P84c). §29 **does** sell "photo
 * insights", so `POST /ai-guidance` and `POST /ai-photo-insights` carry
 * `@Requires('photo.insights')` — the first gated routes this module has ever
 * had. Being advised about a profile is a capability; having one is not.
 *
 * **The country comes from `request.geo`, never from a parameter.** The same
 * rule `/profile-fields` states: a caller who could name their own country
 * could write to a field their jurisdiction hides.
 *
 * **One answer per request.** `PUT /me/profile/fields/:fieldKey` rather than a
 * batch, because each value is validated against a different field and a
 * partial failure in a batch leaves a client unable to say which answer was
 * refused — the structured-field-error property PDD §8.3 asks for elsewhere,
 * applied here by shaping the route rather than the response.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  ProfileUpdateSchema,
  fieldErrorsFromZod,
  isSensitiveProfileField,
  type ProfileCompletion,
  type PhotoInsights,
  type ProfileFieldValueView,
  type ProfileGuidance,
  type ProfilePreview,
  type ProfileView,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../common/exceptions/validation-failed.exception.js';
import { AiThrottle } from '../../security/throttle-buckets.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  PhotoInsightsResponse,
  ProfileCompletionResponse,
  ProfileFieldKeyParamDto,
  ProfileFieldValueResponse,
  ProfileFieldValueWriteDto,
  ProfileFieldVisibilityDto,
  ProfileGuidanceResponse,
  ProfilePreviewQueryDto,
  ProfilePreviewResponse,
  ProfileResponse,
  ProfileUpdateDto,
} from './dto/profile.dto.js';
import { ProfileFieldNotFoundError } from './fields/profile-field.service.js';
import {
  ProfileValueRejectedError,
  ProfileValueService,
  RequiredFieldError,
} from './fields/profile-value.service.js';
import {
  ProfileFieldRuleError,
  ProfileNotVisibleError,
  ProfileService,
} from './profile.service.js';
import { ProfileInsightsService } from './insights/profile-insights.service.js';
import { ProfileStore } from './profile.store.js';
import { ProfileEvents } from './profile.events.js';

/** The slice of the request this reads — the shape `EntitlementRequest` uses. */
interface GeoAwareRequest {
  geo?: { country?: string };
}

@ApiTags('profile')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/profile', version: '1' })
export class MeProfileController {
  constructor(
    private readonly profiles: ProfileService,
    private readonly values: ProfileValueService,
    private readonly store: ProfileStore,
    private readonly events: ProfileEvents,
    private readonly insights: ProfileInsightsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Your whole profile, including what nobody else can see.',
    description:
      'Every answer carries its `visibility`; the preview carries only what survives it. An ' +
      'account that has never edited anything gets a profile of nulls rather than a 404 — the ' +
      'row is created lazily and "empty" and "missing" are the same state.',
  })
  @ApiOkResponse({ type: ProfileResponse })
  async read(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
  ): Promise<ProfileView> {
    return this.profiles.read(actorOf(principal, request));
  }

  @Patch()
  @ApiOperation({
    summary: 'Edit the unified columns and the privacy settings (PROF-1, PROF-5).',
    description:
      '`null` clears a column, an omitted key leaves it. The name and bio rules are config ' +
      '(`profile.display_name_*`, `profile.bio_max_length`); the home location must be a real ' +
      '`locations` row. Not the catalogue answers, and not Date Mode — that is `/me/mode/dating`, ' +
      'whose verified-phone precondition a profile edit must not route around.',
  })
  @ApiOkResponse({ type: ProfileResponse })
  @ApiBadRequestResponse({
    description: 'A configured naming or bio rule refused it; `fieldErrors` says which and why.',
  })
  async update(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Body() body: ProfileUpdateDto,
  ): Promise<ProfileView> {
    const parsed = ProfileUpdateSchema.safeParse(body);
    if (!parsed.success) throw new ValidationFailedException(fieldErrorsFromZod(parsed.error));

    try {
      return await this.profiles.update(actorOf(principal, request), parsed.data);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Get('completion')
  @ApiOperation({
    summary: 'The completion percentage, its elements and what is still missing (PROF-4).',
    description:
      'Recomputed on read as well as on write, so a photo uploaded through `/media` — which does ' +
      'not touch this module — is reflected without a profile edit. Elements are the five ' +
      'unified ones plus every catalogue field offered in your country, weighted by ' +
      '`profile.completion_weights` (uniform until an administrator writes one).',
  })
  @ApiOkResponse({ type: ProfileCompletionResponse })
  async completion(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
  ): Promise<ProfileCompletion> {
    return this.profiles.recompute(actorOf(principal, request));
  }

  @Get('preview')
  @ApiOperation({
    summary: 'Your profile as somebody else sees it (PROF-4).',
    description:
      'Literally the public route (`GET /profiles/:userId`) answered with your own id and a ' +
      'forced audience, so the preview cannot disagree with the real thing. `as=stranger` by ' +
      'default; `as=match` shows what a `matches`-visibility answer looks like.',
  })
  @ApiOkResponse({ type: ProfilePreviewResponse })
  async preview(
    @CurrentUser() principal: Principal,
    @Query() query: ProfilePreviewQueryDto,
  ): Promise<ProfilePreview> {
    try {
      return await this.profiles.preview(principal.id, principal.id, query.as ?? 'stranger');
    } catch (error) {
      throw asHttp(error);
    }
  }

  /*
   * ------------------------------------------------------------------------
   * `PROF-4`'s AI half (P84c · ADR-098)
   * ------------------------------------------------------------------------
   *
   * The **only two gated routes in this module**, which is why the header
   * above says "no `@Requires()` on any route here" of the rest and not of
   * these: §29's matrix does sell "photo insights", and `photo.insights` is
   * what it sells. Editing your own profile is still not a plan capability;
   * being given advice about it is.
   *
   * `POST`, although both read and write nothing. A vision call is billed per
   * image, and a `GET` is what a browser prefetches, a crawler follows and a
   * refresh repeats — three ways to pay a vendor twice for one question
   * nobody asked twice. `GET /gifts/suggestions` is a `GET` because it is
   * grounded in a recipient id and costs one text call; this is not.
   */

  @Post('ai-guidance')
  @AiThrottle()
  @Requires('photo.insights')
  @ApiOperation({
    summary: 'Advice on your own profile (PROF-4, "AI Profile Guidance").',
    description:
      'Each tip names an area of your profile — a completion element key — and carries the ' +
      'platform’s own label for it. The model is shown your bio, your completion elements and ' +
      'which catalogue fields are answered; it is never shown an answer’s value, a name, a ' +
      'birthdate or a location. Every refusal is `available: false`: `photo.insights` is a ' +
      'boolean, so nothing was spent and there is nothing to hand back.',
  })
  @ApiOkResponse({ type: ProfileGuidanceResponse })
  @HttpCode(HttpStatus.OK)
  async guidance(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
  ): Promise<ProfileGuidance> {
    return this.insights.guidance(actorOf(principal, request));
  }

  @Post('ai-photo-insights')
  @AiThrottle()
  @Requires('photo.insights')
  @ApiOperation({
    summary: 'What a model makes of your photographs, and which one to lead with (PROF-4).',
    description:
      'Reads your own profile album — a downscaled, EXIF-stripped variant of each image, never ' +
      'the original — and answers `best` plus a note per photo. It **writes nothing**: ' +
      'reordering your gallery stays your own act through `/media`. `best` and `notes` fail ' +
      'independently, and every refusal is `available: false`.',
  })
  @ApiOkResponse({ type: PhotoInsightsResponse })
  @HttpCode(HttpStatus.OK)
  async photoInsights(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
  ): Promise<PhotoInsights> {
    return this.insights.photoInsights(actorOf(principal, request));
  }

  @Put('fields/:fieldKey')
  @ApiOperation({
    summary: 'Answer one catalogue field (PROF-2, PROF-3).',
    description:
      'Validated against the field: its type, its options (inline or a content catalogue), its ' +
      '`maxSelections` — which is where PROF-2’s limits of 2, 3, 3 and 10 are enforced — and its ' +
      'region rules. A field your region hides is refused, not silently ignored. On a first ' +
      'write the answer takes the field’s catalogued visibility, which is `hidden` for ' +
      'ethnicity, orientation, religion and political views.',
  })
  @ApiOkResponse({ type: ProfileFieldValueResponse })
  @ApiNotFoundResponse({ description: 'No such field.' })
  @ApiBadRequestResponse({
    description: 'The answer does not fit the field; `fieldErrors` carries the reason per field.',
  })
  async putValue(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProfileFieldKeyParamDto,
    @Body() body: ProfileFieldValueWriteDto,
  ): Promise<ProfileFieldValueView> {
    const actor = await this.valueActor(principal, request);

    try {
      const row = await this.values.put(actor, params.fieldKey, {
        value: body.value,
        ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      });

      await this.profiles.recompute(actorOf(principal, request));
      await this.events.publish({
        userId: principal.id,
        change: 'field',
        subjectKey: params.fieldKey,
      });

      return toView(params.fieldKey, row);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Patch('fields/:fieldKey/visibility')
  @ApiOperation({
    summary: 'Change who may see one answer (PROF-5 field-level privacy).',
    description:
      'Feature map §2’s "(show/hide)" control, as its own route: making a client resend an ' +
      'answer in order to hide it is how an answer gets accidentally changed.',
  })
  @ApiOkResponse({ type: ProfileFieldValueResponse })
  @ApiNotFoundResponse({ description: 'You have not answered that field.' })
  async setVisibility(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProfileFieldKeyParamDto,
    @Body() body: ProfileFieldVisibilityDto,
  ): Promise<ProfileFieldValueView> {
    const actor = await this.valueActor(principal, request);

    try {
      const row = await this.values.setVisibility(actor, params.fieldKey, body.visibility);
      await this.events.publish({
        userId: principal.id,
        change: 'visibility',
        subjectKey: params.fieldKey,
      });
      return toView(params.fieldKey, row);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Delete('fields/:fieldKey')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove one answer.',
    description:
      'The one place requiredness is enforced: a required field — the catalogue’s `birthdate`, ' +
      'or Opening Moves in `CA` — cannot be cleared while Date Mode is on. Turning Date Mode ' +
      'off first is the way out, which is the rule PROF-2 actually implies.',
  })
  @ApiNoContentResponse({ description: 'Removed, or there was nothing to remove.' })
  @ApiUnprocessableEntityResponse({ description: 'Required while Date Mode is on.' })
  async removeValue(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProfileFieldKeyParamDto,
  ): Promise<void> {
    const actor = await this.valueActor(principal, request);

    try {
      await this.values.remove(actor, params.fieldKey);
      await this.profiles.recompute(actorOf(principal, request));
      await this.events.publish({
        userId: principal.id,
        change: 'field',
        subjectKey: params.fieldKey,
      });
    } catch (error) {
      throw asHttp(error);
    }
  }

  /**
   * The value actor, which needs one thing the principal does not carry:
   * whether Date Mode is on. Read from `profiles`, which this module owns.
   */
  private async valueActor(
    principal: Principal,
    request: GeoAwareRequest,
  ): Promise<{ userId: string; country?: string | undefined; datingEnabled: boolean }> {
    const profile = await this.store.find(principal.id);
    return {
      ...actorOf(principal, request),
      datingEnabled: profile?.datingEnabled ?? false,
    };
  }
}

function actorOf(
  principal: Principal,
  request: GeoAwareRequest,
): { userId: string; country?: string | undefined } {
  return { userId: principal.id, country: request.geo?.country };
}

function toView(
  fieldKey: string,
  row: { value: unknown; visibility: ProfileFieldValueView['visibility']; updatedAt: Date },
): ProfileFieldValueView {
  return {
    fieldKey,
    value: row.value,
    visibility: row.visibility,
    sensitive: isSensitiveProfileField(fieldKey),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The module's errors, as HTTP.
 *
 * **A rejected value is `ValidationFailedException`** — a 400 whose envelope
 * carries `fieldErrors`, which is the one shape every JEIGER validation failure
 * takes (PDD §8.3, `AllExceptionsFilter`). A form needs to attach "not an option
 * of this field" to the control that sent it, and it must not have to branch on
 * the status code to find out where to look.
 *
 * **A required field that cannot be cleared is a 422**, and the difference is
 * the point: the payload was fine and the *state* refused it, so there is no
 * field for a form to highlight and nothing for the user to correct except the
 * Date Mode toggle.
 */
function asHttp(error: unknown): Error {
  if (error instanceof ProfileValueRejectedError) {
    return new ValidationFailedException(error.errors);
  }
  if (error instanceof ProfileFieldRuleError) {
    return new ValidationFailedException([
      { path: error.path, code: error.issue, message: error.message },
    ]);
  }
  if (error instanceof RequiredFieldError) {
    return new UnprocessableEntityException(error.message);
  }
  if (error instanceof ProfileFieldNotFoundError || error instanceof ProfileNotVisibleError) {
    return new NotFoundException(error.message);
  }
  return error as Error;
}
