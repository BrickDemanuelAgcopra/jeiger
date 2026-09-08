/**
 * The validation boundary for the three P13 consoles (`CFG-2`, `AUTH-7`).
 *
 * CLAUDE.md: validate every boundary. These DTOs are the boundary, and the
 * property worth asserting is that they check against the *shared catalogue*
 * rather than against a list each file keeps — a DTO that knew the role names
 * independently would eventually accept one the seeder never created.
 */

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { BUSINESS_MODULES } from '@jeiger/contracts';

import {
  GrantRoleDto,
  IsRoleKeyConstraint,
  UserIdParamDto,
  UserRoleParamDto,
} from '../../../../src/modules/config/rbac/dto/rbac.dto.js';
import {
  EligibilityRuleBodyDto,
  EligibilityRuleIdParamDto,
} from '../../../../src/modules/config/eligibility/dto/eligibility.dto.js';
import {
  InviteTeamMemberDto,
  IsTeamRoleKeyConstraint,
  BusinessTeamMemberParamDto,
  BusinessTeamParamDto,
} from '../../../../src/modules/business/dto/business-team.dto.js';

const UUID = '11111111-1111-4111-8111-111111111111';

const errorsFor = <T extends object>(type: new () => T, body: unknown): string[] =>
  validateSync(plainToInstance(type, body) as object).map((error) => error.property);

describe('the role-key constraints', () => {
  it('accept a catalogued key and refuse anything else', () => {
    for (const constraint of [new IsRoleKeyConstraint(), new IsTeamRoleKeyConstraint()]) {
      expect(constraint.validate('super_admin')).toBe(true);
      expect(constraint.validate('business.owner')).toBe(true);
      expect(constraint.validate('god_mode')).toBe(false);
      expect(constraint.validate(42)).toBe(false);
    }
  });

  it('say which property was wrong', () => {
    const args = { property: 'role' } as never;
    expect(new IsRoleKeyConstraint().defaultMessage(args)).toContain('role');
    expect(new IsTeamRoleKeyConstraint().defaultMessage(args)).toContain('role');
  });
});

describe('GrantRoleDto', () => {
  it('accepts an internal role with no subject', () => {
    expect(errorsFor(GrantRoleDto, { role: 'trust_safety' })).toEqual([]);
  });

  it('accepts a business role with a subject and the §38 columns', () => {
    expect(
      errorsFor(GrantRoleDto, {
        role: 'business.manager',
        scopeId: UUID,
        jobTitle: 'Head of Bookings',
        locationIds: [UUID],
        modules: ['inbox'],
      }),
    ).toEqual([]);
  });

  it('refuses an uncatalogued role, a non-uuid subject and an unknown module', () => {
    expect(errorsFor(GrantRoleDto, { role: 'god_mode' })).toEqual(['role']);
    expect(errorsFor(GrantRoleDto, { role: 'trust_safety', scopeId: 'nope' })).toEqual(['scopeId']);
    expect(
      errorsFor(GrantRoleDto, { role: 'business.manager', scopeId: UUID, modules: ['everything'] }),
    ).toEqual(['modules']);
  });

  it('refuses a job title longer than a job title', () => {
    expect(
      errorsFor(GrantRoleDto, {
        role: 'business.manager',
        scopeId: UUID,
        jobTitle: 'x'.repeat(81),
      }),
    ).toEqual(['jobTitle']);
  });

  it('leaves the scope pairing to the service, where the role is known', () => {
    // "An internal role names no subject" depends on which role was named, and
    // no decorator can express that — the same division `SetConfigValueDto`
    // makes with the key's own schema.
    expect(errorsFor(GrantRoleDto, { role: 'trust_safety', scopeId: UUID })).toEqual([]);
  });
});

describe('InviteTeamMemberDto', () => {
  it('accepts a well-formed invitation', () => {
    expect(
      errorsFor(InviteTeamMemberDto, {
        userId: UUID,
        role: 'business.analyst',
        modules: [...BUSINESS_MODULES],
      }),
    ).toEqual([]);
  });

  it('refuses a missing account, an unknown role and too many locations', () => {
    expect(errorsFor(InviteTeamMemberDto, { role: 'business.analyst' })).toEqual(['userId']);
    expect(errorsFor(InviteTeamMemberDto, { userId: UUID, role: 'nope' })).toEqual(['role']);
    expect(
      errorsFor(InviteTeamMemberDto, {
        userId: UUID,
        role: 'business.analyst',
        locationIds: Array.from({ length: 201 }, () => UUID),
      }),
    ).toEqual(['locationIds']);
  });
});

describe('the path parameters', () => {
  it('declare every parameter their route carries', () => {
    // The global pipe runs with `forbidNonWhitelisted`, so a DTO that declared
    // only the parameter its handler uses would reject every request.
    expect(errorsFor(UserRoleParamDto, { userId: UUID, assignmentId: UUID })).toEqual([]);
    expect(errorsFor(UserIdParamDto, { userId: UUID })).toEqual([]);
    expect(errorsFor(BusinessTeamParamDto, { businessId: UUID })).toEqual([]);
    expect(errorsFor(BusinessTeamMemberParamDto, { businessId: UUID, assignmentId: UUID })).toEqual(
      [],
    );
    expect(errorsFor(EligibilityRuleIdParamDto, { id: UUID })).toEqual([]);
  });

  it('refuse anything that is not a uuid', () => {
    expect(errorsFor(UserIdParamDto, { userId: '1' })).toEqual(['userId']);
    expect(errorsFor(BusinessTeamParamDto, { businessId: '1' })).toEqual(['businessId']);
  });
});

describe('EligibilityRuleBodyDto', () => {
  it('accepts a rule that names capabilities, countries and an age band', () => {
    expect(
      errorsFor(EligibilityRuleBodyDto, {
        featureKeys: ['event.create.date', 'rps.challenge'],
        countries: ['DE', 'fr'],
        minAgeYears: 0,
        maxAgeYears: 17,
        effect: 'deny',
        enabled: true,
        note: 'court order 2026/17',
      }),
    ).toEqual([]);
  });

  it('refuses an empty capability list, an uncatalogued key and a bad country', () => {
    expect(errorsFor(EligibilityRuleBodyDto, { featureKeys: [], effect: 'deny' })).toEqual([
      'featureKeys',
    ]);
    expect(
      errorsFor(EligibilityRuleBodyDto, { featureKeys: ['make.coffee'], effect: 'deny' }),
    ).toEqual(['featureKeys']);
    expect(
      errorsFor(EligibilityRuleBodyDto, {
        featureKeys: ['rps.challenge'],
        countries: ['Germany'],
        effect: 'deny',
      }),
    ).toEqual(['countries']);
  });

  it('refuses an effect outside allow and deny, and an impossible age', () => {
    expect(
      errorsFor(EligibilityRuleBodyDto, { featureKeys: ['rps.challenge'], effect: 'maybe' }),
    ).toEqual(['effect']);
    expect(
      errorsFor(EligibilityRuleBodyDto, {
        featureKeys: ['rps.challenge'],
        effect: 'deny',
        minAgeYears: 200,
      }),
    ).toEqual(['minAgeYears']);
  });
});
