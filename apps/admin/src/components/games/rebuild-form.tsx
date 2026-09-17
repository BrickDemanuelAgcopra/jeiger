'use client';

/**
 * The leaderboard rebuild — one button, one action, one sentence back.
 * The page decides whether to render it at all (`permission.games.manage`);
 * a viewer without it sees a sentence naming the permission instead, so no
 * control is drawn that would 403 (the P54 rule).
 */

import { useActionState } from 'react';
import { Button } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { rebuildLeaderboardsAction, type RebuildResult } from '@/actions/games.actions';
import { FormMessage } from '@/components/form-message';

type Result = ActionResult<RebuildResult> | undefined;

export function RebuildLeaderboardsForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(
    rebuildLeaderboardsAction,
    undefined,
  );

  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      {csrfField}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? 'Requesting…' : 'Rebuild every board now'}
      </Button>
      <FormMessage
        state={state}
        success="Rebuild requested. The boards read the new figures once the worker has finished; reload in a moment."
      />
    </form>
  );
}
