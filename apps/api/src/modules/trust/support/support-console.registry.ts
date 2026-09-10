/* oxlint-disable no-await-in-loop -- `load` runs one contributor at a time on
   purpose: one account, a handful of panels, each reading its own store. Firing
   them in parallel would multiply the connections a support page holds open for
   no gain a human would notice, and would make the panel order depend on
   timing. */
/**
 * The customer support console — feature map §38's last row.
 *
 * > "Customer support console: user search (ID/phone/email), profile viewer,
 * > account/verification/subscription/entitlement status, match & conversation
 * > viewer (restricted), device/login/location history, moderation history,
 * > appeals, refunds, data requests"
 *
 * Nine panels spanning five modules. The obvious implementation — one service
 * that reads nine tables — is the one CLAUDE.md forbids, and it is also the one
 * that rots: every later prompt that stores something about a person would have
 * to remember to edit a file in `modules/trust`, and *nothing would fail if it
 * did not*. That is exactly the argument `DataRightsRegistry` makes, one console
 * along.
 *
 * So this is a registry with the same contract: a module holding something a
 * support agent needs registers a contributor in its own `onModuleInit`, and
 * the console fans out over whatever is registered.
 *
 * ## Every panel names its own permission
 *
 * A support agent holding `permission.user.read` sees the account panel; the
 * moderation panel needs `permission.case.read`; the conversation viewer needs
 * `permission.user.impersonate`, because reading somebody's correspondence is
 * the same class of act as looking through their eyes. The console asks
 * `RbacService` per panel rather than gating the whole route on the widest
 * permission any panel needs — which would be the arrangement in which
 * everybody who can look up an email address can also read DMs.
 *
 * ## An unavailable panel says so
 *
 * `available: false` with a reason, never an omitted key. "No module can answer
 * this yet" (`unclaimed`), "you may not see it" (`forbidden`) and "it broke"
 * (`failed`) are three different things, and a support agent needs to tell them
 * apart *before* telling a customer anything. A console that silently dropped
 * the subscription panel would have an agent saying "you have no subscription".
 *
 * ## Every read is audited by the caller, not here
 *
 * The registry loads; `AdminSupportController` writes the `admin_audit` row.
 * That is deliberate — the audit belongs with the *decision to look*, which is
 * a route, and putting it here would produce one row per panel for one page
 * view. The one exception is the conversation viewer, which is audited per
 * thread because per thread is what somebody would later ask about.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { SupportPanel, SupportSection } from '@jeiger/contracts';

/** What one module contributes to the console. */
export interface SupportSectionContributor {
  readonly section: SupportSection;
  /** A `PermissionKey`. Checked before `load` is called. */
  readonly permission: string;
  /**
   * Everything this module knows about the account, for a support agent.
   *
   * Implementations return a plain object the console renders. They must not
   * return credentials, tokens, or a decrypted identifier the agent did not
   * already have — `AdminUserSummary`'s rule, one console along.
   */
  load(userId: string): Promise<unknown>;
}

@Injectable()
export class SupportConsoleRegistry {
  private readonly logger = new Logger(SupportConsoleRegistry.name);
  private readonly contributors = new Map<SupportSection, SupportSectionContributor>();

  register(contributor: SupportSectionContributor): void {
    if (this.contributors.has(contributor.section)) {
      throw new Error(
        `Support section "${contributor.section}" is already claimed. Two modules cannot own one panel.`,
      );
    }
    this.contributors.set(contributor.section, contributor);
    this.logger.log(`Registered support section "${contributor.section}"`);
  }

  /** Which sections are claimed. Read by the console's README table and by tests. */
  claimed(): SupportSection[] {
    return [...this.contributors.keys()].toSorted();
  }

  /**
   * Build one account's dossier.
   *
   * @param sections which panels to load. The console passes the ones it wants
   * so a page that only needs moderation history does not wake five modules.
   * @param may answers whether the caller holds a permission — passed in for
   * the reason `ModerationQueueRegistry.board` takes it.
   */
  async load(
    userId: string,
    sections: readonly SupportSection[],
    may: (permission: string) => Promise<boolean>,
  ): Promise<SupportPanel[]> {
    const panels: SupportPanel[] = [];

    for (const section of sections) {
      const contributor = this.contributors.get(section);

      if (contributor === undefined) {
        panels.push({ section, available: false, reason: 'unclaimed', data: null });
        continue;
      }

      if (!(await may(contributor.permission))) {
        panels.push({ section, available: false, reason: 'forbidden', data: null });
        continue;
      }

      try {
        const data = await contributor.load(userId);
        panels.push({ section, available: true, reason: null, data });
      } catch (error) {
        this.logger.error(
          `support section "${section}" could not answer for ${userId}: ${messageOf(error)}`,
        );
        panels.push({ section, available: false, reason: 'failed', data: null });
      }
    }

    return panels;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
