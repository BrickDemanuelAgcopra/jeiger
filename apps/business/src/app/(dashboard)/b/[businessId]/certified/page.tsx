/**
 * The Certified Partner section's landing page: this business's place in the
 * Certified Partner Program, and the programs it may still apply to
 * (TASK-106g · `MON-3`; feature map §39 "Apply for certification"; ADR-162).
 *
 * ## Applying is drawn, and the write answers
 *
 * `POST …/certifications` carries `@Requires('raq')` with the listing's
 * categories on the request, and asks the program's own switch in the service
 * — context `GET /me/can` does not have. So Apply is drawn for every open
 * program this business holds no live place in (`programsToApply`), and a
 * refusal is worded by its step (the P81b rule).
 *
 * ## `past_due` is said where the member looks first
 *
 * A failed statement withholds the badge and new referred jobs until it is
 * paid by hand (ADR-163). It is not a certification state, so the card shows
 * it beside the state and the page opens with a line to the statements.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import type { Certification, CertifiedProgram } from '@jeiger/contracts';

import { CertifiedHeader } from '@/components/certified/certified-header';
import { ApplyButton, WithdrawForm } from '@/components/certified/certified-forms';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { CERTIFIED_PERMISSION, certifiedTabPath } from '@/lib/certified-nav';
import { CERTIFICATION_TONES, programsToApply, withdrawable } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import { availablePrograms, certifications, partnerBilling } from '@/lib/server/certified';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('certified');
  return { title: t('title') };
}

export default async function CertifiedPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, CERTIFIED_PERMISSION)) {
    return <PermissionRequired permission={CERTIFIED_PERMISSION} />;
  }

  const [t, format, programs, mineList, billing] = await Promise.all([
    getTranslations('certified'),
    getFormatter(),
    availablePrograms(businessId),
    certifications(businessId),
    partnerBilling(businessId),
  ]);
  const csrf = <CsrfField />;
  const programById = new Map(
    (programs.ok ? programs.data : []).map((program) => [program.id, program]),
  );
  const pastDue = billing.ok && billing.data.pastDueCertificationIds.length > 0;
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  return (
    <div className="flex flex-col gap-6">
      <CertifiedHeader
        businessId={businessId}
        permissions={mine.permissions}
        active=""
        done={query['done']}
      />

      {pastDue ? (
        <output className="block text-sm text-danger" data-testid="certified-past-due">
          {t('pastDue')}{' '}
          <Link
            href={certifiedTabPath(businessId, 'statements') as Route}
            prefetch={false}
            className="text-link underline underline-offset-2"
          >
            {t('tabs.statements')}
          </Link>
        </output>
      ) : null}

      <Panel title={t('memberships.heading')} description={t('memberships.hint')}>
        {!mineList.ok ? (
          <ReadNotice reason={mineList.reason} />
        ) : mineList.data.length === 0 ? (
          <EmptyNotice>{t('memberships.empty')}</EmptyNotice>
        ) : (
          <ul className="flex flex-col gap-4" data-testid="certifications">
            {mineList.data.map((certification) => (
              <CertificationCard
                key={certification.id}
                certification={certification}
                program={programById.get(certification.programId)}
                businessId={businessId}
                csrf={csrf}
                day={day}
              />
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t('programs.heading')} description={t('programs.hint')}>
        {!programs.ok ? (
          <ReadNotice reason={programs.reason} />
        ) : (
          <ProgramList
            programs={programsToApply(programs.data, mineList.ok ? mineList.data : [])}
            businessId={businessId}
            csrf={csrf}
          />
        )}
      </Panel>

      <Panel title={t('pricing.heading')}>
        <div className="flex flex-col gap-2 text-sm text-foreground-muted">
          <p>{t('pricing.membership')}</p>
          <p>{t('pricing.commission')}</p>
          <p>{t('pricing.statement')}</p>
        </div>
      </Panel>
    </div>
  );
}

async function CertificationCard({
  certification,
  program,
  businessId,
  csrf,
  day,
}: {
  readonly certification: Certification;
  /** The program, when it is still open and so readable here. */
  readonly program: CertifiedProgram | undefined;
  readonly businessId: string;
  readonly csrf: React.ReactNode;
  readonly day: (iso: string) => string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('certified');
  const labels = new Map(
    (program?.criteria ?? []).map((criterion) => [criterion.key, criterion.label]),
  );
  const latest = certification.audits.at(-1);

  return (
    <li
      className="flex flex-col gap-3 rounded-md border border-border p-4"
      data-testid={`certification-${certification.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="type-label">{certification.programName}</h3>
        <Badge
          size="sm"
          tone={CERTIFICATION_TONES[certification.state]}
          data-testid={`certification-state-${certification.id}`}
          data-state={certification.state}
        >
          {t(`states.${certification.state}`)}
        </Badge>
        {certification.billingStatus === 'past_due' ? (
          <Badge size="sm" tone="danger" data-testid={`certification-past-due-${certification.id}`}>
            {t('billingStatuses.past_due')}
          </Badge>
        ) : null}
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-foreground-muted">{t('memberships.badge')}</dt>
          <dd>{certification.badgeLabel}</dd>
        </div>
        <div>
          <dt className="text-foreground-muted">{t('memberships.applied')}</dt>
          <dd>{day(certification.appliedAt)}</dd>
        </div>
        <div>
          <dt className="text-foreground-muted">{t('memberships.certified')}</dt>
          <dd>{certification.certifiedAt === null ? '—' : day(certification.certifiedAt)}</dd>
        </div>
      </dl>
      {certification.reason === null ? null : (
        <p className="text-sm" data-testid={`certification-reason-${certification.id}`}>
          <span className="text-foreground-muted">{t('memberships.reason')}</span>{' '}
          {certification.reason}
        </p>
      )}
      {latest === undefined ? (
        <p className="text-sm text-foreground-muted">{t('memberships.noAudit')}</p>
      ) : (
        <div className="flex flex-col gap-1 text-sm">
          <p>
            {latest.passed
              ? t('memberships.auditPassed', { date: day(latest.auditedAt) })
              : t('memberships.auditFailed', { date: day(latest.auditedAt) })}
          </p>
          <ul className="list-disc pl-5" data-testid={`certification-audit-${certification.id}`}>
            {latest.results.map((result) => (
              <li key={result.criterionKey}>
                {labels.get(result.criterionKey) ?? result.criterionKey}:{' '}
                {result.passed ? t('memberships.met') : t('memberships.notMet')}
                {result.note === null ? null : ` — ${result.note}`}
              </li>
            ))}
          </ul>
        </div>
      )}
      {withdrawable(certification.state) ? (
        <WithdrawForm
          businessId={businessId}
          certificationId={certification.id}
          certified={certification.state === 'certified' || certification.state === 'suspended'}
          csrfField={csrf}
        />
      ) : null}
    </li>
  );
}

async function ProgramList({
  programs,
  businessId,
  csrf,
}: {
  readonly programs: readonly CertifiedProgram[];
  readonly businessId: string;
  readonly csrf: React.ReactNode;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('certified');
  if (programs.length === 0) return <EmptyNotice>{t('programs.empty')}</EmptyNotice>;
  return (
    <ul className="flex flex-col gap-4" data-testid="programs">
      {programs.map((program) => (
        <li
          key={program.id}
          className="flex flex-col gap-2 rounded-md border border-border p-4"
          data-testid={`program-${program.id}`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="type-label">{program.name}</h3>
            <Badge size="sm" tone="success">
              {program.badgeLabel}
            </Badge>
          </div>
          {program.description === null ? null : (
            <p className="text-sm text-foreground-muted">{program.description}</p>
          )}
          <p className="text-sm">{t('programs.criteria')}</p>
          <ul className="list-disc pl-5 text-sm">
            {program.criteria.map((criterion) => (
              <li key={criterion.key}>{criterion.label}</li>
            ))}
          </ul>
          <ApplyButton
            businessId={businessId}
            programId={program.id}
            programName={program.name}
            csrfField={csrf}
          />
        </li>
      ))}
    </ul>
  );
}
