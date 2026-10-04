/**
 * Dates powered by Bee — what a member does (P105b · `DATE-7`; feature map §15;
 * ADR-161).
 *
 * ## Every act asks the pilot first
 *
 * `BeePilotGate.admits` — the `bee` arm of the `bee_pilot` experiment, which
 * contains the invite list and the countries (the flag) — before anything is
 * read. Outside it the home is `{ offered: false }` and every other route is
 * 403 `flag`, the shape every switched-off dating surface answers. The one
 * act not gated is **declining**: a way out is never refused (P69's revoke).
 *
 * ## A day's proposals are drawn once, by the read that needs them
 *
 * Discover's arrangement (P68): the first `GET /me/dating/bee/proposals` of a
 * UTC day claims the day (`bee_proposal_runs`, one row per person per day)
 * and draws; a second read at the same moment lists what is there. A draw
 * that throws gives the day back so the next read tries again. The draw:
 *
 * 1. the same eligible pool the People deck draws from
 *    (`CandidateEngine.recommend`: Date Mode, distance, every filter, every
 *    exclusion and block, Snooze and Incognito);
 * 2. minus anybody this person was ever proposed with, and anybody already
 *    in `bee.daily_proposals` proposals today (the load bound on one person);
 * 3. **only people in the pilot themselves** (`admittedAmong`) — a proposal
 *    has two sides, and Bee is never shown to anybody outside the cohort;
 * 4. only people whose own questionnaire is complete, ranked by how alike
 *    the answers are (`beeCompatibility`), cut to `bee.shortlist_size`;
 * 5. the model picks up to `bee.daily_proposals` of that shortlist, each with
 *    a reason — or, when it cannot (no prompt registered, AI off, a refusal,
 *    too slow, not the agreed JSON, nothing it named exists), the shortlist's
 *    head is proposed with no reason and `rankedBy: 'answers'`.
 *
 * **The model sees answers, never people**: the option labels each person
 * picked, the candidates tagged `C1`…`Cn`. No id, name, age, photograph,
 * place or word a member typed — the questionnaire has no free text (q1082).
 *
 * ## Both sides are re-asked on every read and every accept
 *
 * A proposal is shown only while its other person is still in the pilot,
 * unblocked, visible to the reader (Snooze, Incognito) and has a profile —
 * filtered, never deleted, so a person who comes back finds it again. An
 * accept re-asks all of that plus both people's Date Mode
 * (`SwipeService.assertSwipeable`), and when it is the second accept the match
 * is made **inside** the transaction that marks the proposal (`createFromBee`'s
 * `claim`), so the proposal and the match cannot disagree.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BeeModelAnswerSchema,
  BEE_SCALE,
  beeAnswerIssue,
  beeCompatibility,
  beeProposalStatusAt,
  beeQuestionnaireComplete,
  beeResolvePicks,
  beeRespondDecision,
  matchPairOf,
  type BeeAnswer,
  type BeeAnswerValue,
  type BeeAnswersInput,
  type BeeHome,
  type BeeProposal,
  type BeeProposalPage,
  type BeeQuestionView,
  type BeeResponse,
  type DatingCandidate,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { AI_ENGINE, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import { CandidateEngine, utcDay } from '../candidates/candidate-engine.service.js';
import {
  beeAnswersInvalid,
  beeProposalNotFound,
  beeRespondRefused,
  DatingRejectedError,
  surfaceOff,
  type DatingFieldError,
} from '../dating-errors.js';
import { configContextOf, type DatingActor } from '../dating.types.js';
import { MatchService } from '../matches/match.service.js';
import { SwipeService } from '../swipes/swipe.service.js';
import { BeePilotGate } from './bee-pilot.gate.js';
import { BeeStore, type BeeProposalRow, type BeeQuestionRow } from './bee.store.js';

/** Most proposals one read lists — a day's few plus the still-open ones. */
const PROPOSAL_PAGE_LIMIT = 50;

/** Raised inside a transaction when the row changed under the read; the caller re-reads once. */
class ProposalMoved extends Error {}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The side of the pair `userId` is. */
const sideOf = (row: BeeProposalRow, userId: string): 'a' | 'b' | null =>
  row.userA === userId ? 'a' : row.userB === userId ? 'b' : null;

@Injectable()
export class BeeService {
  private readonly logger = new Logger(BeeService.name);

  constructor(
    private readonly store: BeeStore,
    private readonly gate: BeePilotGate,
    private readonly engine: CandidateEngine,
    private readonly swipes: SwipeService,
    private readonly matches: MatchService,
    private readonly config: ConfigStore,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    @Inject(SOCIAL_GRAPH) private readonly social: SocialGraph,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /* ------------------------------------------------------- questionnaire */

  /** `GET /me/dating/bee`. */
  async home(actor: DatingActor): Promise<BeeHome> {
    if (!(await this.gate.admits(actor))) return { offered: false };
    return this.questionnaireOf(actor.userId);
  }

  /** `PUT /me/dating/bee/answers` — the listed questions' answers; the rest keep theirs. */
  async saveAnswers(
    actor: DatingActor,
    input: BeeAnswersInput,
    now = new Date(),
  ): Promise<BeeHome> {
    if (!(await this.gate.admits(actor))) throw surfaceOff();

    const live = new Map(
      (await this.store.questions(['live'])).map((question) => [question.key, question]),
    );
    const fieldErrors: DatingFieldError[] = [];
    input.answers.forEach((answer, index) => {
      const question = live.get(answer.questionKey);
      const issue =
        question === undefined
          ? `There is no question “${answer.questionKey}” to answer.`
          : beeAnswerIssue(question, answer.value);
      if (issue !== null) {
        fieldErrors.push({ field: `answers.${index}`, code: 'invalid_answer', message: issue });
      }
    });
    if (fieldErrors.length > 0) throw beeAnswersInvalid(fieldErrors);

    await this.store.transaction((manager) =>
      this.store.upsertAnswers(manager, actor.userId, input.answers, now),
    );
    return this.questionnaireOf(actor.userId);
  }

  private async questionnaireOf(userId: string): Promise<BeeHome> {
    const [live, answers] = await Promise.all([
      this.store.questions(['live']),
      this.store.answersOf([userId]),
    ]);
    const liveKeys = new Set(live.map((question) => question.key));
    const mine: BeeAnswer[] = (answers.get(userId) ?? [])
      .filter((answer) => liveKeys.has(answer.questionKey))
      .map((answer) => ({ questionKey: answer.questionKey, value: answer.value }));
    return {
      offered: true,
      questions: live.map(toQuestionView),
      answers: mine,
      complete: beeQuestionnaireComplete(live, new Set(mine.map((answer) => answer.questionKey))),
    };
  }

  /* ------------------------------------------------------------ proposals */

  /** `GET /me/dating/bee/proposals` — draws today's set if it has not been drawn. */
  async proposals(actor: DatingActor, now = new Date()): Promise<BeeProposalPage> {
    if (!(await this.gate.admits(actor))) throw surfaceOff();

    const day = utcDay(now);
    const reason = await this.ensureDrawn(actor, day, now);
    const rows = await this.store.proposalsOf(actor.userId, now, PROPOSAL_PAGE_LIMIT);
    const shown = await this.shownTo(actor, rows, now);
    return {
      day: (await this.store.latestRunDay(actor.userId)) ?? day,
      items: shown.map((row) => toProposalView(row, actor.userId, now)),
      reason,
    };
  }

  /** `POST /me/dating/bee/proposals/:id` — accept or decline. */
  async respond(
    actor: DatingActor,
    proposalId: string,
    response: BeeResponse,
    now = new Date(),
  ): Promise<{ readonly proposal: BeeProposal; readonly matched: boolean }> {
    const first = await this.store.proposal(proposalId);
    const side = first === null ? null : sideOf(first, actor.userId);
    if (first === null || side === null) throw beeProposalNotFound();
    const counterpartId = side === 'a' ? first.userB : first.userA;

    if (response === 'accept') {
      if (!(await this.gate.admits(actor))) throw surfaceOff();
      await this.assertCounterpartShown(actor, counterpartId, now);
      // Both in Date Mode, a block either way, "that person is not
      // available" — the dating engine's own question, asked its own way.
      await this.swipes.assertSwipeable(actor, counterpartId, now);
    }

    for (let attempt = 0; ; attempt += 1) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one retry after a concurrent answer
        return await this.respondOnce(actor, proposalId, side, response, now);
      } catch (error) {
        if (!(error instanceof ProposalMoved) || attempt >= 1) throw error;
      }
    }
  }

  private async respondOnce(
    actor: DatingActor,
    proposalId: string,
    side: 'a' | 'b',
    response: BeeResponse,
    now: Date,
  ): Promise<{ readonly proposal: BeeProposal; readonly matched: boolean }> {
    const row = await this.store.proposal(proposalId);
    if (row === null) throw beeProposalNotFound();
    const outcome = beeRespondDecision(stateFor(row, side), response, now);

    if (outcome === 'match') {
      // A holder, not a `let`: the claim assigns it inside a callback.
      const marked: { row: BeeProposalRow | null } = { row: null };
      const created = await this.matches.createFromBee(
        {
          userA: row.userA,
          userB: row.userB,
          claim: async (manager, matchId) => {
            const locked = await this.store.proposal(proposalId, manager);
            if (
              locked === null ||
              beeRespondDecision(stateFor(locked, side), response, now) !== 'match'
            ) {
              throw new ProposalMoved();
            }
            marked.row = await this.store.answerProposal(
              manager,
              proposalId,
              side,
              'accepted',
              'matched',
              matchId,
            );
          },
        },
        now,
      );
      if ('skipped' in created || marked.row === null) {
        throw new DatingRejectedError('not_found', 'That person is not available.');
      }
      return { proposal: toProposalView(marked.row, actor.userId, now), matched: true };
    }

    const settled = await this.store.transaction(
      async (manager: EntityManager): Promise<BeeProposalRow | { refused: string }> => {
        const locked = await this.store.proposal(proposalId, manager);
        if (locked === null) throw beeProposalNotFound();
        const decision = beeRespondDecision(stateFor(locked, side), response, now);
        switch (decision) {
          case 'match':
            throw new ProposalMoved();
          case 'accepted':
            return this.store.answerProposal(manager, proposalId, side, 'accepted', 'open', null);
          case 'declined':
            return this.store.answerProposal(
              manager,
              proposalId,
              side,
              'declined',
              'declined',
              null,
            );
          case 'unchanged':
            return locked;
          default:
            return { refused: decision };
        }
      },
    );
    if ('refused' in settled) {
      throw beeRespondRefused(settled.refused as 'expired' | 'closed' | 'already_answered');
    }
    return {
      proposal: toProposalView(settled, actor.userId, now),
      matched: settled.status === 'matched',
    };
  }

  /**
   * Draw `day`'s proposals unless they were drawn. Answers why nothing could
   * be drawn (`questionnaire_incomplete`, `no_location`), else `null`.
   */
  private async ensureDrawn(
    actor: DatingActor,
    day: string,
    now: Date,
  ): Promise<'questionnaire_incomplete' | 'no_location' | null> {
    const live = await this.store.questions(['live']);
    const mine = toAnswerMap((await this.store.answersOf([actor.userId])).get(actor.userId));
    if (!beeQuestionnaireComplete(live, new Set(mine.keys()))) return 'questionnaire_incomplete';

    if (!(await this.store.claimRun(actor.userId, day, now))) return null;
    try {
      return await this.draw(actor, day, live, mine, now);
    } catch (error) {
      await this.store.releaseRun(actor.userId, day).catch((release: unknown) => {
        this.logger.warn(`could not give back ${actor.userId}'s Bee day: ${messageOf(release)}`);
      });
      throw error;
    }
  }

  private async draw(
    actor: DatingActor,
    day: string,
    live: readonly BeeQuestionRow[],
    mine: ReadonlyMap<string, BeeAnswerValue>,
    now: Date,
  ): Promise<'no_location' | null> {
    const context = configContextOf(actor);
    const [weights, poolSize, daily, shortlistSize, expiryHours] = await Promise.all([
      this.config.get('dating.weights', context),
      this.config.get('dating.candidate_pool_size', context),
      this.config.get('bee.daily_proposals', context),
      this.config.get('bee.shortlist_size', context),
      this.config.get('bee.proposal_expiry_hours', context),
    ]);

    const drawn = await this.engine.recommend(actor, {
      weights,
      seed: `bee:${day}:${actor.userId}`,
      count: poolSize,
      now,
    });
    if (drawn.reason === 'no_location') return 'no_location';

    const [already, busy] = await Promise.all([
      this.store.counterpartsOf(actor.userId),
      this.store.busyAmong(
        drawn.items.map((item) => item.userId),
        day,
        daily,
      ),
    ]);
    const fresh = drawn.items.filter((item) => !already.has(item.userId) && !busy.has(item.userId));
    const shortlist = await this.shortlist(fresh, live, mine, shortlistSize);
    if (shortlist.length === 0) return null;

    const { picks, rankedBy } = await this.pick(actor, live, mine, shortlist, daily);
    const expiresAt = new Date(now.getTime() + expiryHours * 3_600_000);
    await this.store.insertProposals(
      picks.map((pick) => {
        const { userA, userB } = matchPairOf(actor.userId, pick.userId);
        return {
          userA,
          userB,
          proposedFor: actor.userId,
          day,
          rankedBy,
          reason: pick.reason,
          expiresAt,
        };
      }),
    );
    return null;
  }

  /**
   * The candidates Bee may propose — in the pilot, questionnaire complete,
   * sharing at least one answered question — best answers first, the
   * engine's order breaking ties, cut to `size`.
   */
  private async shortlist(
    candidates: readonly DatingCandidate[],
    live: readonly BeeQuestionRow[],
    mine: ReadonlyMap<string, BeeAnswerValue>,
    size: number,
  ): Promise<{ userId: string; answers: Map<string, BeeAnswerValue>; score: number }[]> {
    if (candidates.length === 0) return [];
    const ids = candidates.map((candidate) => candidate.userId);
    const facts = await this.profiles.candidateFactsOf(ids);
    const admitted = await this.gate.admittedAmong(
      ids.flatMap((userId) => {
        const fact = facts.get(userId);
        return fact === undefined ? [] : [{ userId, country: fact.country }];
      }),
    );
    const answers = await this.store.answersOf([...admitted]);
    const liveKeys = new Set(live.map((question) => question.key));

    const scored: {
      userId: string;
      answers: Map<string, BeeAnswerValue>;
      score: number;
      order: number;
    }[] = [];
    ids.forEach((userId, order) => {
      if (!admitted.has(userId)) return;
      const theirs = toAnswerMap(answers.get(userId));
      if (!beeQuestionnaireComplete(live, new Set(theirs.keys()))) return;
      const { score } = beeCompatibility(live, mine, theirs);
      if (score === null) return;
      // Only live answers ever leave this method.
      for (const key of theirs.keys()) if (!liveKeys.has(key)) theirs.delete(key);
      scored.push({ userId, answers: theirs, score, order });
    });
    scored.sort((left, right) => right.score - left.score || left.order - right.order);
    return scored.slice(0, size).map(({ order: _order, ...rest }) => rest);
  }

  /** The model's picks, or the shortlist's head when it cannot give any. */
  private async pick(
    actor: DatingActor,
    live: readonly BeeQuestionRow[],
    mine: ReadonlyMap<string, BeeAnswerValue>,
    shortlist: readonly { userId: string; answers: Map<string, BeeAnswerValue> }[],
    daily: number,
  ): Promise<{
    picks: { userId: string; reason: string | null }[];
    rankedBy: 'model' | 'answers';
  }> {
    const fallback = {
      picks: shortlist.slice(0, daily).map((item) => ({ userId: item.userId, reason: null })),
      rankedBy: 'answers' as const,
    };
    if (this.ai === null) return fallback;

    const context = configContextOf(actor);
    const [promptKey, timeoutMs, locale] = await Promise.all([
      this.config.get('bee.proposal_prompt_key', context),
      this.config.get('bee.ai_timeout_ms', context),
      this.config.get('notification.default_locale', context),
    ]);
    const byTag = new Map(shortlist.map((item, index) => [`C${index + 1}`, item.userId]));
    const candidatesText = shortlist
      .map((item, index) => `C${index + 1}:\n${renderAnswers(live, item.answers, locale)}`)
      .join('\n\n');

    let text: string;
    try {
      const result = await this.ai.run(
        promptKey,
        { viewer: renderAnswers(live, mine, locale), candidates: candidatesText },
        { ...actor.entitlement, userId: actor.userId },
        { timeoutMs },
      );
      text = result.text;
    } catch (error) {
      // Off, unregistered, refused, too slow — every one is "rank by answers".
      this.logger.log(`Bee ranked by answers for ${actor.userId}: ${messageOf(error)}`);
      return fallback;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.logger.warn(`Bee's model did not answer JSON; ranking by answers`);
      return fallback;
    }
    const answer = BeeModelAnswerSchema.safeParse(parsed);
    if (!answer.success) {
      this.logger.warn(`Bee's model answered the wrong shape; ranking by answers`);
      return fallback;
    }
    const picks = beeResolvePicks(answer.data, byTag, daily);
    if (picks.length === 0) return fallback;
    return {
      picks: picks.map((pick) => ({ userId: pick.candidate, reason: pick.reason })),
      rankedBy: 'model',
    };
  }

  /**
   * The proposals this reader may see now: the other person still in the
   * pilot, unblocked, not hidden from the reader, with a profile in Date Mode.
   * A failed read of blocks or visibility refuses the page (P66/P71's rule:
   * showing somebody their blocker cannot be taken back).
   */
  private async shownTo(
    actor: DatingActor,
    rows: readonly BeeProposalRow[],
    now: Date,
  ): Promise<BeeProposalRow[]> {
    if (rows.length === 0) return [];
    const others = rows.map((row) => (row.userA === actor.userId ? row.userB : row.userA));
    const visible = await this.visibleAmong(actor, others, now);
    return rows.filter((row) => visible.has(row.userA === actor.userId ? row.userB : row.userA));
  }

  private async assertCounterpartShown(
    actor: DatingActor,
    counterpartId: string,
    now: Date,
  ): Promise<void> {
    const visible = await this.visibleAmong(actor, [counterpartId], now);
    if (!visible.has(counterpartId)) {
      throw new DatingRejectedError('not_found', 'That person is not available.');
    }
  }

  private async visibleAmong(
    actor: DatingActor,
    userIds: readonly string[],
    now: Date,
  ): Promise<Set<string>> {
    let blocked: ReadonlySet<string>;
    try {
      blocked = new Set(await this.social.blockedIdsFor(actor.userId));
    } catch (error) {
      this.logger.warn(`could not read blocks for ${actor.userId}: ${messageOf(error)}`);
      throw new DatingRejectedError('unavailable', 'Bee is unavailable right now.');
    }
    const facts = await this.profiles.candidateFactsOf(userIds);
    const present = userIds.filter(
      (userId) => !blocked.has(userId) && facts.get(userId)?.datingEnabled === true,
    );
    const [admitted, hidden] = await Promise.all([
      this.gate.admittedAmong(
        present.map((userId) => ({ userId, country: facts.get(userId)?.country ?? null })),
      ),
      this.engine.hiddenFrom(actor.userId, present, now),
    ]);
    return new Set(present.filter((userId) => admitted.has(userId) && !hidden.has(userId)));
  }
}

/* ------------------------------------------------------------------ helpers */

function stateFor(row: BeeProposalRow, side: 'a' | 'b'): Parameters<typeof beeRespondDecision>[0] {
  return {
    status: row.status,
    expiresAt: row.expiresAt,
    mine: side === 'a' ? row.decisionA : row.decisionB,
    theirs: side === 'a' ? row.decisionB : row.decisionA,
  };
}

function toAnswerMap(
  answers: readonly { readonly questionKey: string; readonly value: BeeAnswerValue }[] | undefined,
): Map<string, BeeAnswerValue> {
  return new Map((answers ?? []).map((answer) => [answer.questionKey, answer.value]));
}

export function toQuestionView(question: BeeQuestionRow): BeeQuestionView {
  return {
    key: question.key,
    kind: question.kind,
    prompt: { ...question.prompt },
    options: question.options.map((option) => ({ key: option.key, labels: { ...option.labels } })),
    required: question.required,
    scale: question.kind === 'scale' ? { min: BEE_SCALE.min, max: BEE_SCALE.max } : null,
  };
}

export function toProposalView(row: BeeProposalRow, userId: string, now: Date): BeeProposal {
  const mine = row.userA === userId;
  return {
    id: row.id,
    counterpartId: mine ? row.userB : row.userA,
    reason: row.reason,
    rankedBy: row.rankedBy,
    status: beeProposalStatusAt(row, now),
    myDecision: mine ? row.decisionA : row.decisionB,
    matchId: row.matchId,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/** A label in `locale`, else English, else the first one written. */
function labelIn(labels: Readonly<Record<string, string>>, locale: string): string {
  return labels[locale] ?? labels['en'] ?? Object.values(labels)[0] ?? '';
}

/**
 * Answers as the model reads them — one line per live question answered,
 * `prompt: label, label` — in the deployment's default language. Catalogue
 * text only: nothing here was typed by a member.
 */
export function renderAnswers(
  live: readonly BeeQuestionRow[],
  answers: ReadonlyMap<string, BeeAnswerValue>,
  locale: string,
): string {
  const lines: string[] = [];
  for (const question of live) {
    const value = answers.get(question.key);
    if (value === undefined) continue;
    const prompt = labelIn(question.prompt, locale);
    if (typeof value === 'number') {
      lines.push(`- ${prompt}: ${value} of ${BEE_SCALE.max}`);
      continue;
    }
    const labels = value.map((key) => {
      const option = question.options.find((candidate) => candidate.key === key);
      return option === undefined ? key : labelIn(option.labels, locale);
    });
    lines.push(`- ${prompt}: ${labels.join(', ')}`);
  }
  return lines.join('\n');
}
