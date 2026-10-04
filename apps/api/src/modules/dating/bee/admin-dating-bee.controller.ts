/**
 * §40's Dating ▸ Bee/Experiments — the API half (P105b · `DATE-7`; feature map
 * §15's Super Admin column "AI assistant console, questionnaire CMS, cohort
 * manager, geo flag"; ADR-161 §4). The console is TASK-105d's.
 *
 * | route | permission |
 * |---|---|
 * | `GET bee` — the assistant console, read-only | `permission.dating.read` |
 * | `GET bee/questions`, `GET bee/questions/:key` | `permission.catalog.read` |
 * | `POST`/`PUT`/`DELETE bee/questions…`, `POST …/status` | `permission.catalog.edit` |
 * | `GET bee/cohort` | `permission.dating.read` |
 * | `POST bee/cohort/members`, `DELETE …/:userId`, `PUT bee/cohort/countries` | `permission.flag.edit` |
 *
 * **The questionnaire is catalogue copy**, so it is the content desk's
 * permission — `permission.catalog.*`, which already covers "write or retire an
 * item in any content catalogue" — rather than a new Dating key. **The cohort
 * is flag targeting**, so writing it asks what writing `/admin/flags` asks
 * (ADR-160 §5's rule: whoever may change who sees a feature). No new
 * permission exists for either.
 *
 * `@AdminOnly()` as well, which `test/admin-routes.e2e.test.ts` sweeps for.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminBeeCountriesInputSchema,
  AdminBeeInviteInputSchema,
  BeeQuestionInputSchema,
  BeeQuestionUpdateSchema,
  type AdminBeeCohort,
  type AdminBeeOverview,
  type BeeQuestion,
  type BeeQuestionList,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminBeeCohortResponse,
  AdminBeeOverviewResponse,
  BeeCohortMemberParamDto,
  BeeCountriesDto,
  BeeInviteDto,
  BeeQuestionFieldsDto,
  BeeQuestionKeyParamDto,
  BeeQuestionListResponse,
  BeeQuestionResponse,
  BeeQuestionTransitionDto,
  CreateBeeQuestionDto,
} from '../dto/bee.dto.js';
import { BeeAdminError, BeeAdminService } from './bee-admin.service.js';
import { parseOrInvalid } from './bee-parse.js';

const DATING_READ = 'permission.dating.read';
const CATALOG_READ = 'permission.catalog.read';
const CATALOG_EDIT = 'permission.catalog.edit';
const FLAG_EDIT = 'permission.flag.edit';

async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof BeeAdminError)) throw error;
    if (error.reason === 'not_found') throw new NotFoundException(error.message);
    if (error.reason === 'conflict') throw new ConflictException(error.message);
    throw new BadRequestException({ message: error.message, reason: 'invalid' });
  }
}

/** The editable fields as a plain object — never the DTO itself (P88a). */
function fieldsOf(body: BeeQuestionFieldsDto): Record<string, unknown> {
  return {
    kind: body.kind,
    prompt: body.prompt,
    options: body.options.map((option) => ({ key: option.key, labels: option.labels })),
    required: body.required,
    position: body.position,
  };
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/dating/bee', version: '1' })
export class AdminDatingBeeController {
  constructor(private readonly bee: BeeAdminService) {}

  /* ------------------------------------------------------ assistant console */

  @Get()
  @RequiresPermission(DATING_READ)
  @ApiOperation({
    summary: 'Dating ▸ Bee: the assistant console, read-only (DATE-7).',
    description:
      'Who the pilot admits (`bee_pilot`’s state, invite-list size and countries), the ' +
      'experiment surface it runs on, the prompt Bee runs and whether a model can answer, the ' +
      'four `bee.*` rules, and counts — never people. Each part names where it is edited.',
  })
  @ApiOkResponse({ type: AdminBeeOverviewResponse })
  async overview(): Promise<AdminBeeOverview> {
    return this.bee.overview();
  }

  /* ------------------------------------------------------- questionnaire */

  @Get('questions')
  @RequiresPermission(CATALOG_READ)
  @ApiOperation({ summary: 'Bee’s questionnaire, every state, in order (DATE-7).' })
  @ApiOkResponse({ type: BeeQuestionListResponse })
  async questions(): Promise<BeeQuestionList> {
    return { items: await this.bee.questions() };
  }

  @Get('questions/:key')
  @RequiresPermission(CATALOG_READ)
  @ApiOperation({ summary: 'One question of Bee’s questionnaire (DATE-7).' })
  @ApiOkResponse({ type: BeeQuestionResponse })
  @ApiNotFoundResponse({ description: 'No such question.' })
  async question(@Param() params: BeeQuestionKeyParamDto): Promise<BeeQuestion> {
    return translate(async () => this.bee.question(params.key));
  }

  @Post('questions')
  @RequiresPermission(CATALOG_EDIT)
  @ApiOperation({
    summary: 'Write a new question, as a draft (DATE-7).',
    description:
      '`single` and `multi` offer 2–12 options; `scale` has none (it is 1–5). Labels are per ' +
      'language. Nobody is asked a draft. Audited.',
  })
  @ApiCreatedResponse({ type: BeeQuestionResponse })
  @ApiBadRequestResponse({ description: 'Not a well-formed question (`fieldErrors`).' })
  @ApiConflictResponse({ description: 'A question with that key exists.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateBeeQuestionDto,
  ): Promise<BeeQuestion> {
    const input = parseOrInvalid(BeeQuestionInputSchema, { key: body.key, ...fieldsOf(body) });
    return translate(async () => this.bee.createQuestion(input, principal.id));
  }

  @Put('questions/:key')
  @RequiresPermission(CATALOG_EDIT)
  @ApiOperation({
    summary: 'Edit a question (DATE-7).',
    description:
      'A draft may change anything. A live question keeps its kind and every option somebody ' +
      'may have picked (relabel, reorder, add, change `required`). A retired one is read-only. ' +
      'Audited.',
  })
  @ApiOkResponse({ type: BeeQuestionResponse })
  @ApiNotFoundResponse({ description: 'No such question.' })
  @ApiConflictResponse({ description: 'The edit is not allowed in the question’s state.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: BeeQuestionKeyParamDto,
    @Body() body: BeeQuestionFieldsDto,
  ): Promise<BeeQuestion> {
    const update = parseOrInvalid(BeeQuestionUpdateSchema, fieldsOf(body));
    return translate(async () => this.bee.updateQuestion(params.key, update, principal.id));
  }

  @Post('questions/:key/status')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(CATALOG_EDIT)
  @ApiOperation({
    summary: 'Publish a draft or retire a live question (DATE-7).',
    description:
      '`publish`: draft → live, asked from now on. `retire`: live → retired, no longer asked ' +
      'and its answers no longer counted (kept for their owners). Audited.',
  })
  @ApiOkResponse({ type: BeeQuestionResponse })
  @ApiNotFoundResponse({ description: 'No such question.' })
  @ApiConflictResponse({ description: 'Not allowed from the question’s state.' })
  async transition(
    @CurrentUser() principal: Principal,
    @Param() params: BeeQuestionKeyParamDto,
    @Body() body: BeeQuestionTransitionDto,
  ): Promise<BeeQuestion> {
    return translate(async () =>
      this.bee.transitionQuestion(params.key, body.action, principal.id),
    );
  }

  @Delete('questions/:key')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(CATALOG_EDIT)
  @ApiOperation({ summary: 'Delete a draft question (DATE-7). Audited.' })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiNotFoundResponse({ description: 'No such question.' })
  @ApiConflictResponse({ description: 'Not a draft — retire a live question instead.' })
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: BeeQuestionKeyParamDto,
  ): Promise<void> {
    await translate(async () => this.bee.deleteQuestion(params.key, principal.id));
  }

  /* ---------------------------------------------------------------- cohort */

  @Get('cohort')
  @RequiresPermission(DATING_READ)
  @ApiOperation({
    summary: 'The pilot’s invite list and countries — `bee_pilot`’s targeting (DATE-7).',
    description:
      '`state` is the flag’s, changed at /admin/flags: the invite list admits people only while ' +
      'it is `beta`. No countries means no country restriction.',
  })
  @ApiOkResponse({ type: AdminBeeCohortResponse })
  async cohort(): Promise<AdminBeeCohort> {
    return this.bee.cohort();
  }

  @Post('cohort/members')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(FLAG_EDIT)
  @ApiOperation({
    summary: 'Invite people to the pilot (DATE-7).',
    description:
      'Adds them to `bee_pilot`’s `targeting.cohort` (at most 500 in all) under the flag’s row ' +
      'lock, audited as a flag write. Whether each is then offered Bee is the experiment’s arm.',
  })
  @ApiOkResponse({ type: AdminBeeCohortResponse })
  @ApiBadRequestResponse({ description: 'Not uuids, or the list would pass 500.' })
  async invite(
    @CurrentUser() principal: Principal,
    @Body() body: BeeInviteDto,
  ): Promise<AdminBeeCohort> {
    const input = parseOrInvalid(AdminBeeInviteInputSchema, { userIds: body.userIds });
    return translate(async () => this.bee.invite(input.userIds, principal.id));
  }

  @Delete('cohort/members/:userId')
  @RequiresPermission(FLAG_EDIT)
  @ApiOperation({ summary: 'Take one person off the invite list (DATE-7). Audited.' })
  @ApiOkResponse({ type: AdminBeeCohortResponse })
  @ApiNotFoundResponse({ description: 'That person is not invited.' })
  async uninvite(
    @CurrentUser() principal: Principal,
    @Param() params: BeeCohortMemberParamDto,
  ): Promise<AdminBeeCohort> {
    return translate(async () => this.bee.uninvite(params.userId, principal.id));
  }

  @Put('cohort/countries')
  @RequiresPermission(FLAG_EDIT)
  @ApiOperation({
    summary: 'The countries the pilot runs in (DATE-7).',
    description:
      '`bee_pilot`’s `targeting.countries`. An empty list removes the restriction — the pilot ' +
      'then runs wherever the invite list reaches. Audited as a flag write.',
  })
  @ApiOkResponse({ type: AdminBeeCohortResponse })
  @ApiBadRequestResponse({ description: 'Not ISO-3166-1 alpha-2, or a country listed twice.' })
  async countries(
    @CurrentUser() principal: Principal,
    @Body() body: BeeCountriesDto,
  ): Promise<AdminBeeCohort> {
    const input = parseOrInvalid(AdminBeeCountriesInputSchema, { countries: body.countries });
    return translate(async () => this.bee.setCountries(input.countries, principal.id));
  }
}
