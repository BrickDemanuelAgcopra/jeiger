'use client';

import type { RpsCycleResult, RpsHandKind, RpsViewState } from '@jeiger/contracts';
import { formatMoney, shareOf } from '../lib/money.js';
import { Badge } from '../components/badge.js';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '../components/sheet.js';
import { MechGlyph } from './mech-glyph.js';

export interface RpsResultSheetProps {
  state: RpsViewState;
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * The Share Date hook (feature map §13, "Share the clash").
   *
   * A slot rather than a button, because sharing needs a deep link and the
   * platform share sheet, and neither belongs in a design-system package.
   */
  shareSlot?: React.ReactNode;
  /** "Next cycle", "Open the event", "Rematch" — navigation, so a slot. */
  actions?: React.ReactNode;
}

/**
 * What happened — one cycle, or the whole match (`RPS-3`, `RPS-5`).
 *
 * The web half of `packages/ui-native/src/game/RpsResultSheet.tsx`, on the same
 * Radix dialog primitive every other JEIGER sheet uses, so it gets the same
 * focus trap and dismissal behaviour.
 *
 * ## It reports; it never decides
 *
 * The headline is chosen from `lastCycleResult.outcome` and `.reason`, which the
 * server decided after verifying both reveals against their commitments (PDD
 * §9.2). The winning hand is *identified* from that outcome — never by comparing
 * `myPick` with `opponentPick`, which would put a second opinion about the
 * result on the client.
 *
 * The settlement block is the same story: `RPS-5` binds winner 0 % / loser
 * 100 %, and the two percentages come from `finalResult`, because PDD §8.3
 * apportionment is what charges a card and a screen must not show a figure the
 * ledger might not agree with.
 *
 * The outcome is always in words. A grey hand beside a lit one is not a message
 * (WCAG 1.4.1).
 */
export function RpsResultSheet({
  state,
  open,
  onOpenChange,
  shareSlot,
  actions,
}: RpsResultSheetProps) {
  const match = state.phase === 'match_result';

  const headline = match ? matchHeadline(state) : cycleHeadline(state);
  const detail = match ? matchDetail(state) : cycleDetail(state);
  const kicker = match ? matchKicker(state) : cycleKicker(state);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        data-slot="rps-result-sheet"
        className="max-h-[88vh] overflow-auto"
      >
        <SheetHeader>
          <SheetTitle>{headline}</SheetTitle>
          <SheetDescription>{detail}</SheetDescription>
        </SheetHeader>

        <div className="flex flex-col items-center gap-3">
          <Badge tone={kicker.tone} mono>
            {kicker.text}
          </Badge>

          {state.lastCycleResult ? <ClashPair result={state.lastCycleResult} /> : null}

          <span className="type-label text-foreground-subtle">
            {`${state.scores.me} – ${state.scores.opponent} · best of ${state.bestOf}`}
          </span>

          <BanterLine line={state.lastCycleResult?.banter ?? null} />
        </div>

        {match && state.finalResult ? (
          <div className="flex flex-col gap-2">
            <span className="type-label text-foreground-subtle">settlement</span>
            {state.stake ? (
              <SettlementRow
                label="Event total"
                value={formatMoney(state.stake.amount, state.stake.currency)}
              />
            ) : null}
            <SettlementRow
              label={state.opponent.name}
              value={shareLine(state.finalResult.opponentPercent, state)}
            />
            <SettlementRow label="You" value={shareLine(state.finalResult.myPercent, state)} />
          </div>
        ) : null}

        {state.cycles && state.cycles.length > 0 ? (
          <div className="flex flex-col gap-2">
            <span className="type-label text-foreground-subtle">cycles</span>
            <div className="flex flex-wrap gap-2">
              {state.cycles.map((cycle) => (
                <CycleChip key={cycle.cycleNo} result={cycle} />
              ))}
            </div>
          </div>
        ) : null}

        {actions || shareSlot ? (
          <SheetFooter className="flex-col gap-2">
            {actions}
            {shareSlot}
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/**
 * The trash-talk bot's line about this cycle (`AI-1`/P84c).
 *
 * **Attributed, always.** Both seats are shown the same line and neither
 * player wrote it, so it is labelled as the commentator's — a sentence
 * appearing under an opponent's name in a game that deliberately relays emote
 * *ids* rather than text (PRD §12 q340) would read as a message they sent.
 *
 * `null` is the ordinary state: the feature ships off, no prompt is registered
 * on a fresh deployment, and a model that refused leaves the column empty. The
 * line is never a fact about the result — the headline above it already said
 * what happened — so it is `aria-hidden`-free but deliberately last.
 */
function BanterLine({ line }: { line: string | null }) {
  if (line === null) return null;

  return (
    <p data-slot="rps-banter" className="max-w-prose text-center">
      <span className="type-label text-foreground-subtle">commentary </span>
      <span className="type-body-sm text-foreground-muted italic">{line}</span>
    </p>
  );
}

function SettlementRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3" aria-label={`${label}: ${value}`}>
      <span className="type-body-sm text-foreground-muted">{label}</span>
      <span className="type-mono text-foreground">{value}</span>
    </div>
  );
}

/** The two hands of a resolved cycle, the winner's joints lit. */
function ClashPair({ result }: { result: RpsCycleResult }) {
  const winner = winningHand(result);
  return (
    <div aria-hidden className="flex items-center gap-4">
      {result.myPick ? (
        <MechGlyph kind={result.myPick} size={CLASH} lit={winner === result.myPick} />
      ) : null}
      {result.opponentPick ? (
        <MechGlyph kind={result.opponentPick} size={CLASH} lit={winner === result.opponentPick} />
      ) : null}
    </div>
  );
}

function CycleChip({ result }: { result: RpsCycleResult }) {
  const winner = winningHand(result);
  return (
    <span
      className="inline-flex items-center gap-1 rounded-pill bg-surface-muted px-2 py-1"
      aria-label={cycleChipLabel(result)}
    >
      <span aria-hidden className="type-label text-foreground-subtle">{`c${result.cycleNo}`}</span>
      {result.myPick ? (
        <MechGlyph kind={result.myPick} size={CHIP} lit={winner === result.myPick} />
      ) : null}
      {result.opponentPick ? (
        <MechGlyph kind={result.opponentPick} size={CHIP} lit={winner === result.opponentPick} />
      ) : null}
    </span>
  );
}

const CLASH = 96;
const CHIP = 20;

/*
 * ---------------------------------------------------------------------------
 * Copy — identical to the native sheet's
 * ---------------------------------------------------------------------------
 */

const HAND_NAME: Readonly<Record<RpsHandKind, string>> = {
  rock: 'Rock',
  paper: 'Paper',
  scissors: 'Scissors',
};

/**
 * The verb each hand wins with.
 *
 * A hand → *verb* map, not a hand → hand one. Nothing here can express which
 * hand beats which: the winner arrives on `lastCycleResult.outcome` and this
 * only supplies the word for the sentence about it.
 */
const HAND_VERB: Readonly<Record<RpsHandKind, string>> = {
  rock: 'crushes',
  paper: 'covers',
  scissors: 'cut',
};

/**
 * Which hand won, read from the server's outcome.
 *
 * `null` for a draw or a cycle nobody played — there was no winning hand, and
 * lighting one would be the component inventing a result.
 */
function winningHand(result: RpsCycleResult): RpsHandKind | null {
  if (result.outcome === 'win') return result.myPick;
  if (result.outcome === 'loss') return result.opponentPick;
  return null;
}

function losingHand(result: RpsCycleResult): RpsHandKind | null {
  if (result.outcome === 'win') return result.opponentPick;
  if (result.outcome === 'loss') return result.myPick;
  return null;
}

function cycleHeadline(state: RpsViewState): string {
  const result = state.lastCycleResult;
  if (!result) return `Cycle ${state.cycleNo}`;

  if (result.reason === 'double_no_pick') return 'Nobody committed.';
  if (result.reason === 'forfeit') {
    return result.outcome === 'win'
      ? `${state.opponent.name} did not pick. Cycle to you.`
      : `You did not pick. Cycle to ${state.opponent.name}.`;
  }
  if (result.outcome === 'draw') return 'Same signal.';

  const winner = winningHand(result);
  const loser = losingHand(result);
  if (!winner || !loser) return `Cycle ${result.cycleNo} resolved.`;
  return `${HAND_NAME[winner]} ${HAND_VERB[winner]} ${HAND_NAME[loser].toLowerCase()}.`;
}

function cycleDetail(state: RpsViewState): string {
  const result = state.lastCycleResult;
  const score = `${state.scores.me} – ${state.scores.opponent}.`;
  if (result?.reason === 'double_no_pick') {
    return `${score} What happens next is the room's call, not yours.`;
  }
  if (result?.outcome === 'draw') return `${score} The cycle replays.`;
  return `${score} Best of ${state.bestOf}.`;
}

function cycleKicker(state: RpsViewState): {
  text: string;
  tone: 'success' | 'danger' | 'neutral';
} {
  switch (state.lastCycleResult?.outcome) {
    case 'win':
      return { text: 'cycle to you', tone: 'success' };
    case 'loss':
      return { text: 'cycle to them', tone: 'danger' };
    default:
      return { text: 'no cycle awarded', tone: 'neutral' };
  }
}

/**
 * The match headline — which is to say, who pays (`RPS-5`).
 *
 * Deliberately not "dinner"; a Date Event's theme can be a climbing pass or a
 * planetarium show, and the design's own copy names the meal only because its
 * mock happens to be a ramen counter.
 */
function matchHeadline(state: RpsViewState): string {
  if (state.finalResult?.outcome === 'win') return `The bill's on ${state.opponent.name}.`;
  if (state.finalResult?.outcome === 'loss') return "The bill's on you.";
  return 'Match over.';
}

function matchDetail(state: RpsViewState): string {
  // TASK-211 (PRD §12 q1335 D1): the result is a suggestion the loser confirms.
  const won = state.finalResult?.outcome === 'win';
  return won
    ? `${state.opponent.name} decides whether to pay for ${state.eventTitle}. Nothing is charged until they confirm.`
    : `It's your call whether to pay for ${state.eventTitle}. Nothing is charged until you confirm.`;
}

function matchKicker(state: RpsViewState): {
  text: string;
  tone: 'success' | 'danger' | 'neutral';
} {
  const score = `${state.scores.me} – ${state.scores.opponent} · final`;
  switch (state.finalResult?.outcome) {
    case 'win':
      return { text: score, tone: 'success' };
    case 'loss':
      return { text: score, tone: 'danger' };
    default:
      return { text: score, tone: 'neutral' };
  }
}

/**
 * `100%` alone means nothing next to a total; the amount is what a reader checks.
 *
 * `shareOf` is the same integer arithmetic `CostShareTable` uses, so this sheet
 * and the apportionment table cannot round differently. Neither of them is the
 * source of a charge.
 */
function shareLine(percent: number, state: RpsViewState): string {
  if (!state.stake) return `${percent}%`;
  return `${formatMoney(shareOf(state.stake.amount, percent), state.stake.currency)} · ${percent}%`;
}

function cycleChipLabel(result: RpsCycleResult): string {
  const picks = [result.myPick ?? 'no pick', result.opponentPick ?? 'no pick'].join(' against ');
  return `Cycle ${result.cycleNo}: ${picks}, ${result.outcome}.`;
}
