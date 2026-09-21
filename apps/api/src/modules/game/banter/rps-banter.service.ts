/**
 * The RPS trash-talk bot (P84c · `AI-1`, `RPS-8`; feature map §33's "New:" row;
 * ADR-098).
 *
 * ## It is P84b's shape, for P84b's reason
 *
 * Nobody is waiting on this. A cycle resolves, the next window opens within the
 * same transaction, and a joke about the hand just played is decoration that is
 * welcome a second or two later and worthless a second or two earlier at the
 * cost of holding two players' arena. So it is a **BullMQ job that calls the
 * synchronous `run()`**, writes a column and is read back — q112's answer for a
 * queued caller, and the reason `rps.trash_talk_timeout_ms` is a worker's bound
 * rather than a person's.
 *
 * It also cannot be anything else. `GameService`'s header is explicit that
 * **nothing that needs a connection runs while the game row's lock is held**
 * (P60's burst run: a hundred cycle opens against a twenty-connection pool
 * waited sixty seconds each), and a model call is the largest connection there
 * is. The enqueue is registered with `afterCommit`, so a rolled-back decision
 * generates nothing.
 *
 * ## Platform copy, addressed to both seats
 *
 * PRD §12 q340 says an emote is an **id** precisely so that the room is not a
 * free-text channel between two people who may be strangers matched for a date.
 * A generated line does not breach that rule, and `rps-ai.ts` states the
 * difference: an emote is *relayed* — one player composes it, JEIGER is the
 * pipe — while this is *published*, nobody composes it, and JEIGER is the
 * author, exactly as it is the author of `outcomeTextFor`'s "You lost the match
 * on a forfeit". So it hangs off the cycle, both seats see the same words, and
 * no client can send one.
 *
 * ## The model is shown a scoreboard
 *
 * P81a's rule for the waitlist estimate, and here it is a privacy rule as well
 * as a cost one: the prompt carries the cycle number, the two hands, how the
 * cycle ended, which **seat** won and the running score. No account id, no
 * display name, no event title, no city. A model that was never told a name
 * cannot put one in a line two people are about to read, and the test asserts
 * it on `provider.lastPrompt` rather than trusting the template.
 *
 * ## Off, and quiet about it
 *
 * `rps_trash_talk` gates nothing in `can()` (§29 sells no tier of it, so a
 * feature key would refuse everybody at `plan` — q543), so it is read here with
 * `FlagsService.isOn()`: the P82b arrangement. It is asked **twice**, by this
 * writer and by the read that renders (`GameService.roomView`), because a
 * paragraph a model wrote is exactly what an operator turning AI off means to
 * stop seeing — ADR-097 §5's rule, and a switch that left jokes on every arena
 * would not be one. The rows survive, so turning it back on brings them back.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { parseRpsBanter, type RpsScore } from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { RpsGameStore } from '../rps-game.store.js';

/** For the log and for the tests, the `DigestOutcome` shape. */
export type BanterOutcome = 'written' | 'unavailable' | 'gone' | 'already';

/**
 * The score **after the cycle this line is about**, recomputed from the rows.
 *
 * Not `rps_games.score`, which is the score *now*. The two are the same at the
 * instant a cycle resolves and diverge as soon as the next one does — and this
 * is a job, so a retry, a backed-up worker or a redelivery an hour later would
 * otherwise produce a sentence describing a scoreboard that belongs to a
 * different hand. P64's rule, in miniature: a figure derived from rows is
 * recomputed, never read off a counter that has moved on.
 *
 * `scoreAfter` only ever increments the winner, so the fold is a count — a
 * draw, a replay and a cancellation all score nothing, which is why the winner
 * is the only field read.
 */
function scoreAsOf(
  cycles: readonly { readonly cycleNo: number; readonly result: unknown }[],
  cycleNo: number,
): RpsScore {
  const score = { challenger: 0, challengee: 0 };
  for (const row of cycles) {
    if (row.cycleNo > cycleNo) continue;
    const winner = (row.result as { winner?: string } | null)?.winner;
    if (winner === 'challenger') score.challenger += 1;
    if (winner === 'challengee') score.challengee += 1;
  }
  return score;
}

@Injectable()
export class RpsBanterService {
  private readonly logger = new Logger(RpsBanterService.name);

  constructor(
    private readonly store: RpsGameStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /**
   * Whether a stored line may be **rendered** — asked by the read path.
   *
   * With no country, because both players are shown one room state: a line that
   * appeared for the seat in one market and not the other would be a bug two
   * people report as two different bugs (the `summariesVisible` argument).
   * Both gates fail **closed**.
   */
  async renderable(): Promise<boolean> {
    try {
      if (!(await this.flags.isOn('rps_trash_talk', {}))) return false;
      return await this.config.get('ai.enabled');
    } catch {
      return false;
    }
  }

  /** Write the line for one resolved cycle. Called by the job and nothing else. */
  async write(gameId: string, cycleNo: number, now = new Date()): Promise<BanterOutcome> {
    if (!(await this.renderable())) return 'unavailable';
    if (this.ai === null) return 'unavailable';

    const [game, cycles] = await Promise.all([
      this.store.findById(gameId),
      this.store.cyclesOf(gameId),
    ]);
    const cycle = cycles.find((row) => row.cycleNo === cycleNo) ?? null;
    // A game or a cycle that has gone — an erasure, a cancellation that
    // cascaded — is not a failure. The job is done.
    if (game === null || cycle === null || cycle.resolvedAt === null) return 'gone';
    if (cycle.banter !== null) return 'already';

    const [promptKey, timeoutMs, maxLength] = await Promise.all([
      this.config.get('rps.trash_talk_prompt_key'),
      this.config.get('rps.trash_talk_timeout_ms'),
      this.config.get('rps.trash_talk_max_length'),
    ]);

    const picks = RpsGameStore.picksOf(cycle);
    const result = (cycle.result ?? {}) as { kind?: string; winner?: string };
    const score = scoreAsOf(cycles, cycleNo);

    // Numbers and closed vocabulary. Nothing here can carry a name: the seats
    // are `challenger` and `challengee`, the hands are the three, and the
    // outcome is one of `RPS_CYCLE_RESOLUTION_KINDS`.
    const answer = await this.run(
      promptKey,
      {
        cycleNo: String(cycleNo),
        bestOf: String(game.bestOf),
        challengerPick: picks.challenger ?? 'none',
        challengeePick: picks.challengee ?? 'none',
        outcome: result.kind ?? 'played',
        winnerSeat: result.winner ?? 'nobody',
        challengerScore: String(score.challenger),
        challengeeScore: String(score.challengee),
        maxLength: String(maxLength),
      },
      // No account and no country: this is a job, and the line is the same for
      // both seats whoever they are. Which is also why the prompt row carries
      // no feature key (q592).
      {},
      timeoutMs,
    );
    if (answer === null) return 'unavailable';

    const line = parseRpsBanter(answer, maxLength);
    if (line === null) {
      // Never the completion itself (ADR-034 §9).
      this.logger.debug(`banter for ${gameId} cycle ${String(cycleNo)} produced nothing usable`);
      return 'unavailable';
    }

    const wrote = await this.store.writeBanter(gameId, cycleNo, line, now);
    return wrote ? 'written' : 'already';
  }

  /** The family's `run()` idiom — see `ai-event-drafter.ts` for why both bounds. */
  private async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    timeoutMs: number,
  ): Promise<string | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });

    const running = this.ai.run(promptKey, variables, context, { timeoutMs });
    running.catch(() => undefined);

    try {
      return await Promise.race([running.then((answer) => answer.text).catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
