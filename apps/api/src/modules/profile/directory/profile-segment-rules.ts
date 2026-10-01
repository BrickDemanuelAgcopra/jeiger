/**
 * The `topics` rule of a saved segment (P100e · `NET-1`; ADR-140 §2).
 *
 * A member's topics are the keys of their `interests` answer — the catalogue
 * §2's profile offers (`content-catalogs.ts`) — and the rule matches anybody
 * who lists **any** of the picked ones. **Public answers only**, the
 * `PROFILE_ATTRIBUTES` rule: an organizer who could target "members interested
 * in X" over answers shared only with matches, or hidden, could learn them one
 * segment count at a time (q935).
 *
 * Its own query rather than `PROFILE_ATTRIBUTES.publicAttributesOf`, because
 * that port answers an empty map when the database cannot be read (insights
 * are advisory). A campaign is not: a read that failed must fail the page,
 * which the queue retries, not quietly drop everybody from it.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { SegmentRule, SegmentRuleProblem } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import {
  SegmentRuleRegistry,
  type SegmentRuleResolver,
  type SegmentScope,
} from '../../notification/broadcasts/segments/segment-rule.registry.js';

const INTERESTS_FIELD_KEY = 'interests';

@Injectable()
export class ProfileSegmentRules implements SegmentRuleResolver, OnModuleInit {
  readonly kinds = ['topics'] as const;

  constructor(
    private readonly registry: SegmentRuleRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /** An unknown key matches nobody; the catalogue is the builder's to offer (q935). */
  async validate(): Promise<readonly SegmentRuleProblem[]> {
    return [];
  }

  async filter(
    _scope: SegmentScope,
    rule: SegmentRule,
    userIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (rule.kind !== 'topics') {
      throw new Error(`The profile module does not answer "${rule.kind}".`);
    }
    if (userIds.length === 0) return new Set();
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT v.user_id
         FROM profile_field_values v
         JOIN profile_fields f ON f.id = v.field_id
        WHERE f.key = $1
          AND v.visibility = 'public'
          AND v.user_id = ANY($2::uuid[])
          AND jsonb_typeof(v.value_json) = 'array'
          AND v.value_json ?| $3::text[]`,
      [INTERESTS_FIELD_KEY, [...userIds], [...rule.interests]],
    );
    return new Set(rows.map((row) => row.user_id));
  }
}
