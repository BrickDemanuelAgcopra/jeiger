/**
 * Setting the floor up (P97c · `RST-2`; feature map §22 row 3: floor plans,
 * server sections, tables).
 *
 * A room is drawn in the business's own units and previewed to scale with
 * the same `FloorMap` the floor uses, so what is set up here is what the host
 * sees. Choosing a table in the preview (`?table=`) opens its form; a new
 * table goes on the room being shown (`?plan=`).
 *
 * Every create and change needs the Guest Manager add-on and every archive
 * does not (ADR-130 §2); the forms are drawn either way and the API answers
 * (P81b). The page says so above them rather than leaving a host to find out
 * from a refusal which half is which.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { FloorMap } from '@/components/floor/floor-map';
import {
  ArchiveForm,
  PlanForm,
  SectionForm,
  TableForm,
  type FloorSetupCopy,
} from '@/components/floor/floor-setup';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { activePlans, floorTableViews, planFromParam } from '@/lib/floor';
import { can } from '@/lib/membership';
import { reservationTabPath } from '@/lib/reservation-nav';
import { floorServers, floorState } from '@/lib/server/floor';
import { membership } from '@/lib/server/memberships';
import { reservationAreas } from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.floorPlans') };
}

export default async function FloorPlansPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t] = await Promise.all([
    params,
    searchParams,
    getTranslations('reservations'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [state, areas, servers] = await Promise.all([
    floorState(businessId),
    reservationAreas(businessId),
    // TASK-331 · the people who may work this floor, for a section's server.
    floorServers(businessId),
  ]);
  const serverOptions = servers.ok ? servers.data : undefined;

  const header = (
    <>
      <PageHeader title={t('tabs.floorPlans')} description={t('floorPlans.subtitle')} />
      <ReservationTabs businessId={businessId} active="floor-plans" />
      <p className="text-sm text-foreground-muted" data-testid="floor-plans-addon">
        {t('floorPlans.addonHint')}
      </p>
    </>
  );

  if (!state.ok) {
    return (
      <>
        {header}
        <Panel title={t('floorPlans.plansTitle')}>
          <ReadNotice reason={state.reason} />
        </Panel>
      </>
    );
  }

  const floor = state.data;
  const plans = activePlans(floor.plans);
  const plan = planFromParam(
    floor.plans,
    typeof query['plan'] === 'string' ? query['plan'] : undefined,
  );
  const sections = floor.sections.filter((section) => !section.archived);
  const views = plan === null ? [] : floorTableViews(floor, plan.id, [], new Date(floor.now));
  const selected = views.find((view) => view.table.id === query['table'])?.table ?? undefined;
  const setupPath = reservationTabPath(businessId, 'floor-plans');

  const copy: FloorSetupCopy = {
    planName: t('floorPlans.planName'),
    width: t('floorPlans.width'),
    height: t('floorPlans.height'),
    sortOrder: t('floorPlans.sortOrder'),
    sortOrderHint: t('floorPlans.sortOrderHint'),
    addPlan: t('floorPlans.addPlan'),
    savePlan: t('floorPlans.savePlan'),
    archivePlan: t('floorPlans.archivePlan'),
    archived: t('floorPlans.archived'),
    saved: t('floorPlans.saved'),
    sectionName: t('floorPlans.sectionName'),
    colour: t('floorPlans.colour'),
    addSection: t('floorPlans.addSection'),
    saveSection: t('floorPlans.saveSection'),
    archiveSection: t('floorPlans.archiveSection'),
    server: t('floorPlans.server'),
    serverNone: t('floorPlans.serverNone'),
    serverUnnamed: t('floorPlans.serverUnnamed'),
    serverGone: t('floorPlans.serverGone'),
    label: t('floorPlans.label'),
    minCovers: t('floorPlans.minCovers'),
    maxCovers: t('floorPlans.maxCovers'),
    shape: t('floorPlans.shape'),
    shapes: {
      round: t('floorPlans.shapes.round'),
      square: t('floorPlans.shapes.square'),
      rectangle: t('floorPlans.shapes.rectangle'),
      booth: t('floorPlans.shapes.booth'),
      bar: t('floorPlans.shapes.bar'),
    },
    x: t('floorPlans.x'),
    y: t('floorPlans.y'),
    tableWidth: t('floorPlans.tableWidth'),
    tableHeight: t('floorPlans.tableHeight'),
    rotation: t('floorPlans.rotation'),
    area: t('floorPlans.area'),
    noArea: t('floorPlans.noArea'),
    section: t('floorPlans.sectionField'),
    noSection: t('floorPlans.noSectionOption'),
    room: t('floorPlans.room'),
    addTable: t('floorPlans.addTable'),
    saveTable: t('floorPlans.saveTable'),
    archiveTable: t('floorPlans.archiveTable'),
  };

  const planOptions = plans.map((room) => ({ value: room.id, label: room.name }));
  const areaOptions = (areas.ok ? areas.data : [])
    .filter((area) => area.active)
    .map((area) => ({ value: area.id, label: area.name }));
  const sectionOptions = sections.map((section) => ({ value: section.id, label: section.name }));
  const statuses = {
    available: t('floor.statuses.available'),
    seated: t('floor.statuses.seated'),
    cleaning: t('floor.statuses.cleaning'),
    blocked: t('floor.statuses.blocked'),
  };

  return (
    <>
      {header}

      <Panel title={t('floorPlans.plansTitle')} description={t('floorPlans.plansHint')}>
        <div className="space-y-6">
          {plans.length === 0 ? <EmptyNotice>{t('floorPlans.noPlans')}</EmptyNotice> : null}
          <ul className="divide-y divide-border">
            {plans.map((room) => (
              <li
                key={`${room.id}:${room.name}:${String(room.width)}:${String(room.height)}:${String(room.sortOrder)}`}
                className="space-y-2 py-3"
                data-testid="plan-row"
              >
                <PlanForm
                  businessId={businessId}
                  plan={room}
                  csrfField={<CsrfField />}
                  copy={copy}
                />
                <ArchiveForm
                  businessId={businessId}
                  kind="plan"
                  id={room.id}
                  label={`${copy.archivePlan}: ${room.name}`}
                  csrfField={<CsrfField />}
                  copy={copy}
                />
              </li>
            ))}
          </ul>
          <PlanForm businessId={businessId} csrfField={<CsrfField />} copy={copy} />
        </div>
      </Panel>

      <Panel title={t('floorPlans.sectionsTitle')} description={t('floorPlans.sectionsHint')}>
        <div className="space-y-6">
          {sections.length === 0 ? <EmptyNotice>{t('floorPlans.noSections')}</EmptyNotice> : null}
          <ul className="divide-y divide-border">
            {sections.map((section) => (
              <li
                key={`${section.id}:${section.name}:${section.colour}:${section.staffUserId ?? ''}`}
                className="space-y-2 py-3"
                data-testid="section-row"
              >
                <SectionForm
                  businessId={businessId}
                  section={section}
                  servers={serverOptions}
                  csrfField={<CsrfField />}
                  copy={copy}
                />
                <ArchiveForm
                  businessId={businessId}
                  kind="section"
                  id={section.id}
                  label={`${copy.archiveSection}: ${section.name}`}
                  csrfField={<CsrfField />}
                  copy={copy}
                />
              </li>
            ))}
          </ul>
          <SectionForm
            businessId={businessId}
            servers={serverOptions}
            csrfField={<CsrfField />}
            copy={copy}
          />
          <p className="text-sm text-foreground-muted">
            {t(serverOptions === undefined ? 'floorPlans.serverNote' : 'floorPlans.serverHint')}
          </p>
        </div>
      </Panel>

      {plan === null ? null : (
        <Panel
          title={t('floorPlans.tablesTitle', { room: plan.name })}
          description={t('floorPlans.tablesHint')}
          actions={
            plans.length > 1 ? (
              <nav aria-label={t('floor.rooms')} className="flex flex-wrap gap-2 text-sm">
                {plans.map((room) => (
                  <Link
                    key={room.id}
                    href={`${setupPath}?plan=${encodeURIComponent(room.id)}` as Route}
                    aria-current={room.id === plan.id ? 'page' : undefined}
                    className="text-link underline underline-offset-2"
                  >
                    {room.name}
                  </Link>
                ))}
              </nav>
            ) : undefined
          }
        >
          <div className="space-y-6">
            {views.length === 0 ? (
              <EmptyNotice>{t('floorPlans.noTables')}</EmptyNotice>
            ) : (
              <FloorMap
                plan={plan}
                views={views}
                selectedTableId={selected?.id ?? null}
                tableHref={(tableId) =>
                  `${setupPath}?plan=${encodeURIComponent(plan.id)}&table=${encodeURIComponent(tableId)}`
                }
                copy={{
                  mapLabel: t('floorPlans.previewLabel', { room: plan.name }),
                  describe: (view) =>
                    `${t('floor.describe.base', {
                      label: view.table.label,
                      status: statuses[view.table.status],
                      min: view.table.minCovers,
                      max: view.table.maxCovers,
                    })} — ${t('floorPlans.edit')}`,
                  caption: () => '',
                }}
              />
            )}

            {selected === undefined ? null : (
              <div
                className="space-y-2 rounded-md border border-border p-4"
                data-testid="table-edit"
              >
                <TableForm
                  // Keyed on the stored row, so a save redraws it with what was kept.
                  key={JSON.stringify(selected)}
                  businessId={businessId}
                  planId={plan.id}
                  plans={planOptions}
                  table={selected}
                  areas={areaOptions}
                  sections={sectionOptions}
                  csrfField={<CsrfField />}
                  copy={copy}
                />
                <ArchiveForm
                  businessId={businessId}
                  kind="table"
                  id={selected.id}
                  label={`${copy.archiveTable}: ${selected.label}`}
                  csrfField={<CsrfField />}
                  copy={copy}
                />
              </div>
            )}

            <TableForm
              businessId={businessId}
              planId={plan.id}
              plans={planOptions}
              areas={areaOptions}
              sections={sectionOptions}
              csrfField={<CsrfField />}
              copy={copy}
            />
          </div>
        </Panel>
      )}
    </>
  );
}
