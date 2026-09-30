/**
 * What the AI receptionist can *do* on a call beyond talking (P99a · `AIP-1`;
 * feature map §23 row 2; ADR-133 §4).
 *
 * The receptionist lives in `modules/ai` and a restaurant's book lives in
 * `modules/restaurant`; "book a table for four at eight" belongs to the book.
 * So this is a registry, the `BroadcastAudienceRegistry` shape: a module that
 * owns something a caller may ask for registers a **skill** in its own
 * `onModuleInit`, and the receptionist offers the model the skills a business
 * has, runs the one it proposes, and speaks what the skill answers. The
 * receptionist never reads the owner's tables and the owner never sees a call
 * beyond what it is handed.
 *
 * Provided by the `@Global()` `AiModule` and depending on nothing, so every
 * composition root resolves it wherever a contributor lives (P88a's rule).
 * P99a shipped the registry with **no** skill; P99b's Host mode
 * (`modules/restaurant/host/host-skills.ts`, ADR-134) is its first contributor:
 * reservations, the waitlist, the current wait, dietary questions and ordering
 * links.
 *
 * A skill's `run` must **validate its own input** — it is a model's proposal,
 * exactly as untrusted as anything a caller says — and answer in the call's
 * language. A throw is "I can't do that by phone", never a dropped call.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { ReceptionistSkillResult } from '@jeiger/contracts';

/** What a skill is told about the call it runs in. */
export interface ReceptionistSkillCall {
  readonly callId: string;
  readonly businessId: string;
  /** BCP-47: the language the caller chose; the spoken answer must be in it. */
  readonly language: string;
  /** E.164, or `null` when withheld. A skill that needs one says so in its answer. */
  readonly callerNumber: string | null;
  readonly now: Date;
}

export interface ReceptionistSkill {
  /** `<owner>.<verb>`, e.g. `host.book_reservation`. */
  readonly key: string;
  /** One line the model reads: what it does and which inputs it takes. */
  readonly description: string;
  /** Whether this business may use it now (its flag, its add-on, its listing). */
  availableFor(businessId: string): Promise<boolean>;
  run(
    input: Readonly<Record<string, string | number | boolean>>,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult>;
}

@Injectable()
export class ReceptionistSkillRegistry {
  private readonly logger = new Logger(ReceptionistSkillRegistry.name);
  private readonly skills = new Map<string, ReceptionistSkill>();

  /** A duplicate key replaces the earlier skill, warned (a module may be built twice in one root). */
  register(skill: ReceptionistSkill): void {
    if (this.skills.has(skill.key)) {
      this.logger.warn(`receptionist skill ${skill.key} registered twice; the later one wins`);
    }
    this.skills.set(skill.key, skill);
  }

  /** The skills this business may use now. A skill that cannot answer is left out. */
  async availableFor(businessId: string): Promise<ReceptionistSkill[]> {
    const answers = await Promise.all(
      [...this.skills.values()].map(async (skill) => {
        try {
          return (await skill.availableFor(businessId)) ? skill : null;
        } catch (error) {
          this.logger.warn(
            `skill ${skill.key} could not say whether it is available: ` +
              (error instanceof Error ? error.message : 'unknown error'),
          );
          return null;
        }
      }),
    );
    return answers.filter((skill): skill is ReceptionistSkill => skill !== null);
  }

  /**
   * Run a skill the model proposed, or `null` when it is not one this business
   * has or it failed — both of which the caller hears as "I can't do that".
   */
  async run(
    key: string,
    input: Readonly<Record<string, string | number | boolean>>,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult | null> {
    const skill = this.skills.get(key);
    if (skill === undefined) return null;
    try {
      if (!(await skill.availableFor(call.businessId))) return null;
      return await skill.run(input, call);
    } catch (error) {
      this.logger.warn(
        `skill ${key} failed on call ${call.callId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
    }
  }
}
