/**
 * TASK-251 (PRD §12 q1479): a party's or a friendly game's details on the
 * event page, in the reader's language. Only what was answered is drawn; an
 * organizer gets a link to change it.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatMoney } from '@jeiger/ui';
import { sportFamilyOf, type EventOccasionWrite } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';

interface Line {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

export async function OccasionSummary({
  occasion,
  currency,
  locale,
  editHref,
}: {
  readonly occasion: EventOccasionWrite;
  readonly currency: string;
  readonly locale: string;
  readonly editHref: string | null;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('events.occasion');
  const yes = (value: boolean): string => t(value ? 'summary.yes' : 'summary.no');
  const money = (minor: number): string => formatMoney(minor, currency, locale);
  const lines: Line[] = [];
  const add = (key: string, label: string, value: string | undefined): void => {
    if (value !== undefined) lines.push({ key, label, value });
  };

  if (occasion.occasion === 'party') {
    const d = occasion.details;
    add('kind', t('party.kind'), t(`party.kinds.${d.partyKind}`));
    add('capacity', t('party.capacity'), d.capacity === undefined ? undefined : String(d.capacity));
    if (d.capacity !== undefined) add('waitlist', t('party.waitlist'), yes(d.waitlist));
    add('plusOnes', t('party.plusOnes'), String(d.plusOnesPerGuest));
    add('approval', t('party.approval'), yes(d.guestApproval));
    add('guestList', t('party.guestList'), t(`party.guestLists.${d.guestListVisibility}`));
    add(
      'rsvpClose',
      t('party.rsvpClose'),
      d.rsvpCloseHours === undefined
        ? undefined
        : t('summary.hoursBefore', { hours: d.rsvpCloseHours }),
    );
    add('dressCode', t('party.dressCode'), d.dressCode);
    add('bring', t('party.bring'), d.bringList.length === 0 ? undefined : d.bringList.join(', '));
    add('payer', t('party.payer'), t(`party.payers.${d.payer}`));
    add(
      'chipIn',
      t('summary.chipIn'),
      d.chipInMinor === undefined ? undefined : money(d.chipInMinor),
    );
    add('note', t('note'), d.note);
  } else {
    const d = occasion.details;
    add('sport', t('game.sport'), d.sport === 'other' ? d.sportName : t(`game.sports.${d.sport}`));
    add(
      'players',
      t('summary.players'),
      t('summary.playersRange', { min: d.playersMin, max: d.playersMax }),
    );
    add('skill', t('game.skill'), t(`game.skills.${d.skill}`));
    if (d.rating !== undefined) {
      const { min, max, system } = d.rating;
      add(
        'rating',
        t(`game.ratings.${system}`),
        min === undefined && max === undefined
          ? t('summary.any')
          : `${min === undefined ? '–' : String(min)} – ${max === undefined ? '–' : String(max)}`,
      );
    }
    if (d.gender !== 'any') add('gender', t('game.gender'), t(`game.genders.${d.gender}`));
    if (d.ageMin !== undefined || d.ageMax !== undefined) {
      add('ages', t('summary.ages'), `${d.ageMin ?? 13} – ${d.ageMax ?? 99}`);
    }
    // TASK-261: a competitive game says so; friendly is the default and unsaid.
    if (d.competitive === true) add('competitive', t('game.competitive'), yes(true));
    const family = sportFamilyOf(d.sport);
    if (family === 'racket' && d.racket !== undefined) {
      add('format', t('game.format'), t(`game.racketFormats.${d.racket.format}`));
      add('partner', t('game.partner'), t(`game.partners.${d.racket.partner}`));
      add('courts', t('game.courts'), String(d.racket.courts));
      add(
        'scoring',
        t('game.scoring'),
        d.racket.scoring === undefined ? undefined : t(`game.scorings.${d.racket.scoring}`),
      );
    }
    if (family === 'bowling' && d.bowling !== undefined) {
      const b = d.bowling;
      add('lanes', t('game.lanes'), String(b.lanes));
      add('perLane', t('game.perLane'), String(b.perLane));
      add('bowlingFormat', t('game.bowlingFormat'), t(`game.bowlingFormats.${b.format}`));
      add(
        'length',
        t('game.length'),
        b.length === 'games'
          ? `${String(b.games ?? '')} ${t('game.games')}`
          : `${String(b.hours ?? '')} ${t('game.hours')}`,
      );
      add('shoes', t('game.shoes'), yes(b.shoes));
      add(
        'handicap',
        t('game.bowlingHandicap'),
        b.handicap === undefined
          ? yes(false)
          : `${String(b.handicap.pct)}% / ${String(b.handicap.basis)}`,
      );
    }
    if (family === 'team' && d.team !== undefined) {
      add('sides', t('game.sides'), d.team.sides);
      add('courtSize', t('game.courtSize'), t(`game.courtSizes.${d.team.courtSize}`));
      add('teams', t('game.teams'), t(`game.picks.${d.team.teams}`));
      add(
        'playTo',
        t('game.playTo'),
        d.team.playTo === undefined ? undefined : String(d.team.playTo),
      );
    }
    if (family === 'golf' && d.golf !== undefined) {
      const g = d.golf;
      add('holes', t('game.holes'), t('game.holesCount', { holes: g.holes }));
      add('golfFormat', t('game.golfFormat'), t(`game.golfFormats.${g.format}`));
      add(
        'teeTimes',
        t('game.teeTimes'),
        t('summary.teeTimes', { count: g.teeTimes, interval: g.teeIntervalMin, size: g.groupSize }),
      );
      add('handicaps', t('game.useHandicaps'), yes(g.useHandicaps));
      if (g.pairWithStrangers === true) add('pairing', t('game.pairWithStrangers'), yes(true));
      add('teeBox', t('game.teeBox'), g.teeBox);
      add('transport', t('game.transport'), t(`game.transports.${g.transport}`));
      add(
        'pin',
        t('game.closestToPin'),
        g.closestToPinHole === undefined ? undefined : String(g.closestToPinHole),
      );
      add(
        'drive',
        t('game.longestDrive'),
        g.longestDriveHole === undefined ? undefined : String(g.longestDriveHole),
      );
      const covers = [
        g.includesGreenFee ? t('game.greenFee') : null,
        g.includesCart ? t('game.cart') : null,
        g.includesMeal ? t('game.meal') : null,
      ].filter((value): value is string => value !== null);
      add('covers', t('game.feeCovers'), covers.length === 0 ? undefined : covers.join(', '));
    }
    add(
      'cost',
      t('summary.cost'),
      d.costPerPlayerMinor === undefined ? undefined : money(d.costPerPlayerMinor),
    );
    add(
      'autoCancel',
      t('summary.autoCancel'),
      d.autoCancelHours === undefined
        ? undefined
        : t('summary.hoursBefore', { hours: d.autoCancelHours }),
    );
    add(
      'withdraw',
      t('summary.withdraw'),
      d.withdrawCutoffHours === undefined
        ? undefined
        : t('summary.hoursBefore', { hours: d.withdrawCutoffHours }),
    );
    add('bring', t('game.bring'), d.bring);
    add('note', t('note'), d.note);
  }

  return (
    <section
      aria-labelledby="occasion-heading"
      className={glassPanel()}
      data-testid="occasion-summary"
      data-occasion={occasion.occasion}
    >
      <h2 id="occasion-heading" className="type-h3">
        {t(`${occasion.occasion}.summaryHeading`)}
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {lines.map((line) => (
          <div key={line.key} className="contents">
            <dt className="text-foreground-muted">{line.label}</dt>
            <dd>{line.value}</dd>
          </div>
        ))}
      </dl>
      {editHref === null ? null : (
        <Link href={editHref} className="self-start text-sm underline underline-offset-4">
          {t('summary.edit')}
        </Link>
      )}
    </section>
  );
}
