/**
 * Whose turn it is (TASK-331 · `RST-8`).
 *
 * Every section in turn order by the venue's rule, with the next one said in
 * a sentence — the thing a host looks for — and each section's server, the
 * guests at their tables now and the guests they have had today. A server can
 * be sent off or brought back here; one who is off is never suggested.
 *
 * It is a suggestion drawn from what has already happened: seating a party
 * anywhere is the whole update, and this panel says so rather than offering a
 * "seat with next" button that would pick a table for the host.
 */

import type { FloorRotationRule, FloorRotationView } from '@jeiger/contracts';
import { FLOOR_ROTATION_RULES, inRotation } from '@jeiger/contracts';
import { Badge, Select } from '@jeiger/ui';

import { bringServerBack, sendServerOff, setRotationRule } from '@/actions/floor.actions';
import { ActionForm, Submit } from '@/components/action-form';

export interface RotationCopy {
  readonly next: (name: string, section: string) => string;
  readonly nobody: string;
  readonly unnamed: string;
  readonly noServer: string;
  readonly off: string;
  readonly now: (count: number) => string;
  readonly today: (count: number) => string;
  readonly lastSeated: (time: string) => string;
  readonly notSeated: string;
  readonly sendOff: (name: string) => string;
  readonly bringBack: (name: string) => string;
  readonly rule: string;
  readonly rules: Readonly<Record<FloorRotationRule, string>>;
  readonly saveRule: string;
  readonly saved: string;
  readonly hint: string;
}

export function RotationPanel({
  businessId,
  rotation,
  csrfField,
  copy,
  time,
}: {
  readonly businessId: string;
  readonly rotation: FloorRotationView;
  readonly csrfField: React.ReactNode;
  readonly copy: RotationCopy;
  /** An instant as the venue's wall clock. */
  readonly time: (iso: string) => string;
}): React.JSX.Element {
  const next = rotation.sections.find((section) => section.sectionId === rotation.nextSectionId);

  return (
    <div className="space-y-4" data-testid="rotation">
      <p className="text-sm font-medium" data-testid="rotation-next">
        {next === undefined
          ? copy.nobody
          : copy.next(next.serverName ?? copy.unnamed, next.sectionName)}
      </p>

      <ol className="divide-y divide-border">
        {rotation.sections.map((section) => {
          const name = section.serverName ?? copy.unnamed;
          return (
            <li
              key={`${section.sectionId}:${String(section.onDuty)}`}
              className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm"
              data-testid="rotation-row"
              data-in-rotation={inRotation(section)}
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{section.sectionName}</span>
                <span className="text-foreground-muted">
                  {section.staffUserId === null ? copy.noServer : name}
                </span>
                {section.staffUserId !== null && !section.onDuty ? (
                  <Badge size="sm">{copy.off}</Badge>
                ) : null}
              </span>
              <span className="flex flex-wrap items-center gap-3 text-foreground-muted">
                <span>{copy.now(section.currentCovers)}</span>
                <span>{copy.today(section.totalCovers)}</span>
                <span>
                  {section.lastSeatedAt === null
                    ? copy.notSeated
                    : copy.lastSeated(time(section.lastSeatedAt))}
                </span>
                {section.staffUserId === null ? null : (
                  <ActionForm
                    action={section.onDuty ? sendServerOff : bringServerBack}
                    csrfField={csrfField}
                    hidden={{ businessId, sectionId: section.sectionId }}
                    className="inline-flex"
                    label={section.onDuty ? copy.sendOff(name) : copy.bringBack(name)}
                  >
                    <Submit variant="ghost" size="sm">
                      {section.onDuty ? copy.sendOff(name) : copy.bringBack(name)}
                    </Submit>
                  </ActionForm>
                )}
              </span>
            </li>
          );
        })}
      </ol>

      <ActionForm
        action={setRotationRule}
        csrfField={csrfField}
        hidden={{ businessId }}
        success={copy.saved}
        className="flex flex-wrap items-end gap-3"
      >
        <Select
          name="rule"
          label={copy.rule}
          defaultValue={rotation.rule}
          options={FLOOR_ROTATION_RULES.map((rule) => ({ value: rule, label: copy.rules[rule] }))}
        />
        <Submit variant="secondary">{copy.saveRule}</Submit>
      </ActionForm>
      <p className="text-xs text-foreground-muted">{copy.hint}</p>
    </div>
  );
}
