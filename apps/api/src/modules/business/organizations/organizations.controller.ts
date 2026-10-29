/**
 * Enterprise organizations' routes (P101a · `ADS-3`; feature map §27 row 1; ADR-141).
 *
 * | Route | Gate |
 * |---|---|
 * | `POST /organizations` | `@Requires('enterprise.organizations')` (flag `enterprise_organizations`) |
 * | `GET /organizations/:id`, `…/locations`, `…/location-groups` | any business-ladder grant at the organization or one of its groups (else 404) |
 * | `PATCH /organizations/:id`, `PATCH …/locations/:locationId` | `permission.business.edit` at the organization |
 * | `DELETE /organizations/:id`, `…/locations*`, `…/location-groups*`, `…/team*` | `permission.team.manage` at the organization; adding a location also asks it **at the listing** (q956) |
 * | `POST …/imports`, `POST …/imports/:importId/apply` | `@Requires('enterprise.bulk')` **and** `permission.business.edit` at the organization; each row is asked again at its listing |
 * | `GET …/imports*`, `DELETE …/imports/:importId` | `permission.business.edit` at the organization |
 * | `GET /me/organizations` | the caller's own grants |
 * | `GET /businesses/:businessId/organization`, `POST …/organization/leave` | `permission.team.manage` at the listing |
 *
 * Running what you made carries `@RequiresPermission` rather than `@Requires()`
 * (P87b); the two acts that **change listings in bulk** carry both, so turning
 * the capability off stops a validated file from being applied.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  BusinessOrganization,
  MyOrganizations,
  Organization,
  OrganizationImport,
  OrganizationImportList,
  OrganizationLocation,
  OrganizationLocationGroup,
  OrganizationLocationGroupList,
  OrganizationLocationList,
  OrganizationTeam,
  OrganizationTeamGrant,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { ORGANIZATION_EDIT, ORGANIZATION_TEAM } from './organization.constants.js';
import {
  AddOrganizationLocationDto,
  CreateOrganizationDto,
  CreateOrganizationImportDto,
  LocationGroupDto,
  LocationGroupMembersDto,
  OrganizationAssignmentParamDto,
  OrganizationBusinessParamDto,
  OrganizationGroupParamDto,
  OrganizationImportParamDto,
  OrganizationLocationParamDto,
  OrganizationParamDto,
  OrganizationTeamGrantDto,
  UpdateOrganizationDto,
  UpdateOrganizationLocationDto,
} from './organization.dto.js';
import { translateOrganizationError } from './organization.errors.js';
import { OrganizationImportService, type Importer } from './organization-import.service.js';
import { OrganizationService } from './organization.service.js';
import { WithOrganizationContext } from './organization-context.guard.js';

const AT_ORGANIZATION = { scopeParam: 'organizationId' } as const;
const AT_BUSINESS = { scopeParam: 'businessId' } as const;

function importerOf(principal: Principal, request: EntitlementRequest): Importer {
  return { userId: principal.id, context: buildEntitlementContext(request) };
}

@ApiTags('organizations')
@ApiBearerAuth()
@WithOrganizationContext()
@Controller({ path: 'organizations', version: '1' })
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationService,
    private readonly imports: OrganizationImportService,
  ) {}

  /* ------------------------------------------------------- organization */

  @Post()
  @Requires('enterprise.organizations')
  @ApiOperation({
    summary: 'Found an organization — a brand account over several listings (§27 row 1).',
    description:
      'Lands `active`; the founder becomes its Owner, a grant that reaches every location.',
  })
  @ApiCreatedResponse({ description: 'The organization.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateOrganizationDto,
  ): Promise<Organization> {
    return translateOrganizationError(async () => this.organizations.create(body, principal.id));
  }

  @Get(':organizationId')
  @ApiOperation({
    summary: 'One organization, to anybody holding a grant at it or one of its groups.',
  })
  @ApiOkResponse({ description: 'The organization.' })
  async read(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
  ): Promise<Organization> {
    return translateOrganizationError(async () =>
      this.organizations.read(params.organizationId, principal.id),
    );
  }

  @Patch(':organizationId')
  @RequiresPermission(ORGANIZATION_EDIT, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Rename it or change its description. `null` clears the description.' })
  @ApiOkResponse({ description: 'The organization.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
    @Body() body: UpdateOrganizationDto,
  ): Promise<Organization> {
    return translateOrganizationError(async () =>
      this.organizations.update(params.organizationId, body, principal.id),
    );
  }

  @Delete(':organizationId')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Close it: every location is let go and no grant reaches anything.' })
  @ApiNoContentResponse({ description: 'Closed.' })
  async close(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
  ): Promise<void> {
    await translateOrganizationError(async () =>
      this.organizations.close(params.organizationId, principal.id),
    );
  }

  /* ---------------------------------------------------------- locations */

  @Get(':organizationId/locations')
  @ApiOperation({ summary: 'Every location, current and past, oldest first.' })
  @ApiOkResponse({ description: 'The locations.' })
  async locations(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
  ): Promise<OrganizationLocationList> {
    return translateOrganizationError(async () =>
      this.organizations.locations(params.organizationId, principal.id),
    );
  }

  @Post(':organizationId/locations')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({
    summary: 'Add a listing as a location.',
    description:
      'You must also manage the listing’s own team (q956). A listing is a location of one ' +
      'organization at a time (q957).',
  })
  @ApiCreatedResponse({ description: 'The location.' })
  async addLocation(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
    @Body() body: AddOrganizationLocationDto,
  ): Promise<OrganizationLocation> {
    return translateOrganizationError(async () =>
      this.organizations.addLocation(params.organizationId, body, principal.id),
    );
  }

  @Patch(':organizationId/locations/:locationId')
  @RequiresPermission(ORGANIZATION_EDIT, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Set or clear a location’s store code.' })
  @ApiOkResponse({ description: 'The location.' })
  async updateLocation(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationLocationParamDto,
    @Body() body: UpdateOrganizationLocationDto,
  ): Promise<OrganizationLocation> {
    return translateOrganizationError(async () =>
      this.organizations.updateLocation(
        params.organizationId,
        params.locationId,
        body.storeCode,
        principal.id,
      ),
    );
  }

  @Delete(':organizationId/locations/:locationId')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Let a location go; the team’s reach into it ends at once.' })
  @ApiNoContentResponse({ description: 'Removed.' })
  async removeLocation(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationLocationParamDto,
  ): Promise<void> {
    await translateOrganizationError(async () =>
      this.organizations.removeLocation(params.organizationId, params.locationId, principal.id),
    );
  }

  /* ---------------------------------------------------- location groups */

  @Get(':organizationId/location-groups')
  @ApiOperation({ summary: 'Location groups and their current members.' })
  @ApiOkResponse({ description: 'The groups.' })
  async groups(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
  ): Promise<OrganizationLocationGroupList> {
    return translateOrganizationError(async () =>
      this.organizations.groups(params.organizationId, principal.id),
    );
  }

  @Post(':organizationId/location-groups')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Create a location group (a region, a format, a franchisee).' })
  @ApiCreatedResponse({ description: 'The group.' })
  async createGroup(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
    @Body() body: LocationGroupDto,
  ): Promise<OrganizationLocationGroup> {
    return translateOrganizationError(async () =>
      this.organizations.createGroup(params.organizationId, body.name, principal.id),
    );
  }

  @Patch(':organizationId/location-groups/:groupId')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Rename a location group.' })
  @ApiOkResponse({ description: 'The group.' })
  async renameGroup(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationGroupParamDto,
    @Body() body: LocationGroupDto,
  ): Promise<OrganizationLocationGroup> {
    return translateOrganizationError(async () =>
      this.organizations.renameGroup(
        params.organizationId,
        params.groupId,
        body.name,
        principal.id,
      ),
    );
  }

  @Put(':organizationId/location-groups/:groupId/members')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Replace a group’s members; each must be an active location.' })
  @ApiOkResponse({ description: 'The group.' })
  async setMembers(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationGroupParamDto,
    @Body() body: LocationGroupMembersDto,
  ): Promise<OrganizationLocationGroup> {
    return translateOrganizationError(async () =>
      this.organizations.setGroupMembers(
        params.organizationId,
        params.groupId,
        body.businessIds,
        principal.id,
      ),
    );
  }

  @Delete(':organizationId/location-groups/:groupId')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a location group and the grants made at it.' })
  @ApiNoContentResponse({ description: 'Deleted.' })
  async deleteGroup(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationGroupParamDto,
  ): Promise<void> {
    await translateOrganizationError(async () =>
      this.organizations.deleteGroup(params.organizationId, params.groupId, principal.id),
    );
  }

  /* --------------------------------------------------------------- team */

  @Get(':organizationId/team')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Every grant at the organization and at each of its location groups.' })
  @ApiOkResponse({ description: 'The team.' })
  async team(@Param() params: OrganizationParamDto): Promise<OrganizationTeam> {
    return translateOrganizationError(async () => this.organizations.team(params.organizationId));
  }

  @Post(':organizationId/team')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @ApiOperation({
    summary: 'Grant one of §38’s business roles at the organization or at one location group.',
    description: '`modules` narrows it to dashboard sections, as on one listing’s team.',
  })
  @ApiCreatedResponse({ description: 'The grant.' })
  async grant(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationParamDto,
    @Body() body: OrganizationTeamGrantDto,
  ): Promise<OrganizationTeamGrant> {
    return translateOrganizationError(async () =>
      this.organizations.grant(params.organizationId, body, principal.id),
    );
  }

  @Delete(':organizationId/team/:assignmentId')
  @RequiresPermission(ORGANIZATION_TEAM, AT_ORGANIZATION)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a grant. The last Owner at the organization stays.' })
  @ApiNoContentResponse({ description: 'Revoked.' })
  async revoke(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationAssignmentParamDto,
  ): Promise<void> {
    await translateOrganizationError(async () =>
      this.organizations.revoke(params.organizationId, params.assignmentId, principal.id),
    );
  }

  /* ------------------------------------------------------------ imports */

  @Get(':organizationId/imports')
  @RequiresPermission(ORGANIZATION_EDIT, AT_ORGANIZATION)
  @ApiOperation({ summary: 'The latest bulk-update files, newest first.' })
  @ApiOkResponse({ description: 'The imports.' })
  async listImports(@Param() params: OrganizationParamDto): Promise<OrganizationImportList> {
    return translateOrganizationError(async () => this.imports.list(params.organizationId));
  }

  @Post(':organizationId/imports')
  @Requires('enterprise.bulk')
  @RequiresPermission(ORGANIZATION_EDIT, AT_ORGANIZATION)
  @ApiOperation({
    summary: 'Validate a bulk-update CSV across the locations — writes nothing to any listing.',
    description:
      'Every refused row is named by record and column; the rows that pass are stored to be ' +
      'applied. At most `enterprise.import_max_rows` rows. Photos are not importable (q960).',
  })
  @ApiCreatedResponse({ description: 'The dry run.' })
  async createImport(
    @CurrentUser() principal: Principal,
    @Req() request: EntitlementRequest,
    @Param() params: OrganizationParamDto,
    @Body() body: CreateOrganizationImportDto,
  ): Promise<OrganizationImport> {
    return translateOrganizationError(async () =>
      this.imports.create(params.organizationId, body.csv, importerOf(principal, request)),
    );
  }

  @Get(':organizationId/imports/:importId')
  @RequiresPermission(ORGANIZATION_EDIT, AT_ORGANIZATION)
  @ApiOperation({
    summary: 'One import: its dry run and, once applied, what happened to each row.',
  })
  @ApiOkResponse({ description: 'The import.' })
  async readImport(@Param() params: OrganizationImportParamDto): Promise<OrganizationImport> {
    return translateOrganizationError(async () =>
      this.imports.read(params.organizationId, params.importId),
    );
  }

  @Post(':organizationId/imports/:importId/apply')
  @Requires('enterprise.bulk')
  @RequiresPermission(ORGANIZATION_EDIT, AT_ORGANIZATION)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Apply a validated import, one listing at a time through its own services.',
    description: 'Each row is checked again; a refused section is recorded and the rest carry on.',
  })
  @ApiOkResponse({ description: 'The import with its results.' })
  async applyImport(
    @CurrentUser() principal: Principal,
    @Req() request: EntitlementRequest,
    @Param() params: OrganizationImportParamDto,
  ): Promise<OrganizationImport> {
    return translateOrganizationError(async () =>
      this.imports.apply(params.organizationId, params.importId, importerOf(principal, request)),
    );
  }

  @Delete(':organizationId/imports/:importId')
  @RequiresPermission(ORGANIZATION_EDIT, AT_ORGANIZATION)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Discard a validated import.' })
  @ApiNoContentResponse({ description: 'Discarded.' })
  async discardImport(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationImportParamDto,
  ): Promise<void> {
    await translateOrganizationError(async () =>
      this.imports.discard(params.organizationId, params.importId, principal.id),
    );
  }
}

@ApiTags('organizations')
@ApiBearerAuth()
@Controller({ version: '1' })
export class MyOrganizationsController {
  constructor(private readonly organizations: OrganizationService) {}

  @Get('me/organizations')
  @ApiOperation({
    summary: 'Every organization this account holds a grant at, or at one of its location groups.',
  })
  @ApiOkResponse({ description: 'The organizations.' })
  async mine(@CurrentUser() principal: Principal): Promise<MyOrganizations> {
    return this.organizations.mine(principal.id);
  }

  @Get('businesses/:businessId/organization')
  @RequiresPermission(ORGANIZATION_TEAM, AT_BUSINESS)
  @ApiOperation({ summary: 'The organization this listing is a location of now.' })
  @ApiOkResponse({ description: 'The organization and the location row.' })
  async ofBusiness(@Param() params: OrganizationBusinessParamDto): Promise<BusinessOrganization> {
    return translateOrganizationError(async () =>
      this.organizations.organizationOf(params.businessId),
    );
  }

  @Post('businesses/:businessId/organization/leave')
  @RequiresPermission(ORGANIZATION_TEAM, AT_BUSINESS)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Take this listing out of its organization.' })
  @ApiNoContentResponse({ description: 'Left.' })
  async leave(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationBusinessParamDto,
  ): Promise<void> {
    await translateOrganizationError(async () =>
      this.organizations.leave(params.businessId, principal.id),
    );
  }
}
