/**
 * Choosing a doubles partner on the phone (TASK-244g · `TRN-4`).
 *
 * The API names a partner **by account** (`partnerUserId`) and nothing else, so
 * the phone offers the person's friends — the one list of accounts it may show
 * — each named through their public profile, as the cosmetic gift screen does
 * (`app/games/gift/[itemId].tsx`). Friends are `friends_enabled`'s: a refused
 * list says that choosing a partner needs friends rather than drawing an empty
 * picker. Whether the chosen friend may be entered is the API's answer
 * (`partner_invalid`).
 */

import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { Radio, useTheme } from '@jeiger/ui-native';

import { Loading } from '@/components/Screen';
import { publicProfile } from '@/lib/api/profile';
import { friends } from '@/lib/api/social';
import type { TournamentCopy } from '@/lib/tournament-copy';

interface Choice {
  readonly userId: string;
  readonly name: string;
}

export function PartnerPicker({
  value,
  onChange,
  copy,
  testID,
}: {
  readonly value: string | null;
  readonly onChange: (userId: string) => void;
  readonly copy: TournamentCopy;
  readonly testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  const [choices, setChoices] = useState<readonly Choice[] | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const list = await friends();
        const named = await Promise.all(
          list.items.map(async (row) => ({
            userId: row.userId,
            name:
              (await publicProfile(row.userId).catch(() => null))?.displayName?.trim() ||
              copy.unnamed,
          })),
        );
        if (live) setChoices(named);
      } catch {
        if (live) setChoices(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [copy]);

  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  if (choices === undefined) return <Loading testID={`${testID}-loading`} />;
  if (choices === null) {
    return (
      <Text style={caption} testID={`${testID}-off`}>
        {copy.friendsOff}
      </Text>
    );
  }
  if (choices.length === 0) {
    return (
      <Text style={caption} testID={`${testID}-none`}>
        {copy.noFriends}
      </Text>
    );
  }
  return (
    <Radio
      label={copy.choosePartner}
      options={choices.map((choice) => ({ value: choice.userId, label: choice.name }))}
      {...(value === null ? {} : { value })}
      onChange={onChange}
      testID={testID}
    />
  );
}
