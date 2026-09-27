/**
 * The region a rules view is resolved for (`SVC-1`; P95 · TASK-095).
 *
 * `GET /admin/services/rules?region=GB` resolves every figure the way a
 * request from that country would; without one, the global answer. A GET form
 * rather than a control that changes anything, and an ill-formed code is
 * simply not sent — the route would refuse it with a 400.
 */

import { Button, Input } from '@jeiger/ui';

/** An ISO 3166-1 alpha-2 code, upper-cased, or `undefined`. */
export function regionOf(value: string | undefined): string | undefined {
  const code = value?.trim().toUpperCase();
  return code !== undefined && /^[A-Z]{2}$/u.test(code) ? code : undefined;
}

export function RegionForm({ region }: { readonly region: string | undefined }): React.JSX.Element {
  return (
    <form className="flex items-end gap-2">
      <Input
        name="region"
        label="Resolve for country"
        defaultValue={region ?? ''}
        placeholder="GB"
        maxLength={2}
        mono
      />
      <Button type="submit" size="sm" variant="secondary">
        Resolve
      </Button>
    </form>
  );
}
