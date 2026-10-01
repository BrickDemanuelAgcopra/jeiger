/**
 * A saved segment's rules as one sentence per rule (P100k · TASK-100k;
 * ADR-140 §2, q931).
 *
 * No hooks but next-intl's and no `async`, so it renders on the server for the
 * list and for one segment's page. A value the choices no longer list is named
 * generically ("a group no longer in the network"), never by its id alone.
 */

import { useLocale, useTranslations } from 'next-intl';
import type { SegmentRule } from '@jeiger/contracts';

import type { BuilderChoices } from '@/components/segments/segment-builder';

function labelsOf(
  keys: readonly string[],
  choices: readonly { readonly key: string; readonly label: string }[] | null | undefined,
): { readonly named: string[]; readonly unnamed: number } {
  const named: string[] = [];
  let unnamed = 0;
  for (const key of keys) {
    const choice = choices?.find((entry) => entry.key === key);
    if (choice === undefined) unnamed += 1;
    else named.push(choice.label);
  }
  return { named, unnamed };
}

export function SegmentRulesSummary({
  rules,
  choices,
}: {
  readonly rules: readonly SegmentRule[];
  readonly choices: BuilderChoices;
}): React.JSX.Element {
  const t = useTranslations('segments.summary');
  const list = new Intl.ListFormat(useLocale(), { type: 'disjunction' });

  const sentence = (rule: SegmentRule): string => {
    switch (rule.kind) {
      case 'group': {
        const { named, unnamed } = labelsOf(rule.groupIds, choices.groups);
        return t('group', {
          groups: list.format([
            ...named,
            ...(unnamed > 0 ? [t('otherGroups', { n: unnamed })] : []),
          ]),
        });
      }
      case 'joined_within':
        return t('joined_within', { days: rule.days });
      case 'attended':
        return t('attended', { days: rule.withinDays });
      case 'rsvp_status': {
        const event = choices.events?.find((entry) => entry.id === rule.eventId);
        return t('rsvp_status', {
          answers: list.format(rule.statuses.map((status) => t(`status.${status}`))),
          event: event?.title ?? t('anEvent'),
        });
      }
      case 'topics': {
        const { named, unnamed } = labelsOf(rule.interests, choices.interests);
        return t('topics', {
          interests: list.format([
            ...named,
            ...(unnamed > 0 ? [t('otherInterests', { n: unnamed })] : []),
          ]),
        });
      }
    }
  };

  return (
    <ul className="list-disc space-y-0.5 pl-5 text-sm" data-testid="segment-rules-summary">
      {rules.map((rule) => (
        <li key={rule.kind}>{sentence(rule)}</li>
      ))}
    </ul>
  );
}
