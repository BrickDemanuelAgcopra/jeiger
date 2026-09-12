/**
 * The account lookup.
 *
 * ## A `GET` form, so a result is a link
 *
 * Most of what a support agent does with this is paste the result into a
 * ticket. A `POST` would make every account view unshareable and would put a
 * re-submit prompt in front of anybody using the back button.
 *
 * The term is in the URL, which means it is in the console's own access logs.
 * That is acceptable and deliberate: the term is an account id, an address or a
 * number that the agent already has in front of them from the ticket, and the
 * *lookup itself* is already recorded — `AdminUsersController` is
 * `@AdminOnly()` and carries `permission.user.read`.
 *
 * ## There is no browse, by construction
 *
 * `AdminUserSearchSchema` takes exactly one of `id` or `identifier`, and an
 * address or number resolves through a keyed blind index — email and phone are
 * column-encrypted, so a `LIKE` over them is not slow, it is impossible. That is
 * what stops this console being a way to enumerate the user base, and it is a
 * property of the data model rather than of this form.
 */

import { Button } from '@jeiger/ui';

export function UserSearch({ term }: { readonly term?: string | undefined }): React.JSX.Element {
  return (
    <form method="get" className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-foreground-muted">Account id, email address or phone number</span>
        <input
          name="q"
          defaultValue={term ?? ''}
          autoComplete="off"
          spellCheck={false}
          placeholder="11111111-1111-4111-8111-111111111111"
          className="h-10 w-full min-w-80 rounded-input border border-border bg-surface-sunken px-3 font-mono text-sm"
        />
      </label>
      <Button type="submit" variant="secondary">
        Find
      </Button>
    </form>
  );
}
