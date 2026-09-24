/**
 * §40's Profiles section — `PROF-6` explained (P87d; feature map §2 row 22's
 * Super Admin column, "Sharing flag, deep-link security, referral analytics").
 *
 * Nothing is edited here, and that is the design (the P54/P64/P85e rule: a
 * rule another surface owns is explained, not edited). The flag is
 * `/admin/flags`' and the lifetime and cap are `/admin/config`'s; both are
 * resolved through the services the feature itself runs on, so the panel
 * cannot drift from what it describes.
 *
 * The third of §2's three words is the figures, and they are **recomputed from
 * `profile_recommendations`** rather than read off a counter — the same
 * arithmetic run twice gives the same answer, and a counter that drifts from
 * the table it claims to describe is worse than none (P64). An unmeasured rate
 * is `null` and a console draws it blank, never nought per cent (P85e).
 *
 * `permission.catalog.read` rather than a new key: it is what §40's Profiles
 * node already asks for, and a nav node must name what its routes actually ask
 * (P85e). It is non-mutating, so the Read-only Auditor, derived as every
 * non-mutating internal permission, can see this.
 *
 * `@AdminOnly()` as well, which `test/admin-routes.e2e.test.ts` sweeps for.
 */

import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdminRecommendationRules } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { AdminRecommendationRulesResponse } from '../dto/recommendation.dto.js';
import { ProfileRecommendationService } from './profile-recommendation.service.js';

const READ = 'permission.catalog.read';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/profile/recommendations', version: '1' })
export class AdminRecommendationController {
  constructor(private readonly recommendations: ProfileRecommendationService) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Recommend-a-profile: the flag, the link rules and the referral figures (PROF-6).',
    description:
      '`enabled` is the `profile_recommendations` flag resolved with no context — a flag ' +
      'targeted at a country will read false here and still be on where it is targeted. ' +
      '`rules` is `profile.recommendation_rules` as the feature resolves it. `insights` counts ' +
      'links **created** in the window, so the four figures move together; `acceptanceRate` is ' +
      'null rather than zero when nothing was recommended. Nothing is edited here: the flag is ' +
      '/admin/flags and the rules are /admin/config.',
  })
  @ApiOkResponse({ type: AdminRecommendationRulesResponse })
  async rules(): Promise<AdminRecommendationRules> {
    return this.recommendations.insights();
  }
}
