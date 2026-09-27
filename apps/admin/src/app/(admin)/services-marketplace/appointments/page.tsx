/**
 * Services Marketplace ▸ Appointments (`SVC-1`; feature map §21 row
 * "Appointments": "provider integrations"; P95 · TASK-095).
 *
 * `GET /admin/services/appointments`, newest first, and
 * `services.appointment_rules` (PRD §12 q527). Read-only: an appointment is
 * requested by a person and confirmed or declined by the business. There are
 * no calendar-provider integrations to configure — a business links its own
 * booking page or offers slots (q528).
 */

import type { Metadata } from 'next';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { APPOINTMENT_STATUSES } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { Facts } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { can } from '@/lib/operator';
import { SERVICES_CONSOLES } from '@/lib/services-consoles';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { listAppointments, SERVICES_PAGE_SIZE, serviceRules } from '@/lib/server/services';

export const metadata: Metadata = { title: 'Appointments' };

const PATH = '/services-marketplace/appointments';

export default async function AppointmentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = APPOINTMENT_STATUSES.find((value) => value === one(params['status']));
  const businessId = one(params['businessId'])?.trim() || undefined;
  const offset = offsetOf(one(params['offset']));
  const [session, appointments, rules, settings] = await Promise.all([
    currentSession(),
    listAppointments({ status, businessId, offset }),
    serviceRules(undefined),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Appointments"
        description="Consultations people asked a business for, and whether the business confirmed them. Read-only."
      />
      <Panel
        title="Appointments"
        description={
          appointments.ok
            ? pageSummary(appointments.data.items.length, appointments.data.total, 'appointments')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...APPOINTMENT_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="businessId" label="Business" defaultValue={businessId ?? ''} mono />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {appointments.ok ? (
          <>
            <DataTable
              caption="Appointments, newest first"
              empty={
                status === undefined && businessId === undefined
                  ? 'Nobody has asked for an appointment yet.'
                  : 'No appointment matched that filter.'
              }
              columns={[
                { key: 'when', header: 'When (UTC)', mono: true },
                { key: 'business', header: 'Business', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'lead', header: 'From a lead', mono: true },
                { key: 'created', header: 'Asked', mono: true },
              ]}
              rows={appointments.data.items.map((appointment) => ({
                key: appointment.id,
                cells: {
                  when: `${appointment.startsAt.slice(0, 16).replace('T', ' ')} → ${appointment.endsAt.slice(11, 16)}`,
                  business: appointment.businessId,
                  status: (
                    <Badge mono size="sm">
                      {appointment.status}
                    </Badge>
                  ),
                  lead: appointment.leadId ?? <Dash />,
                  created: appointment.createdAt.slice(0, 16).replace('T', ' '),
                },
              }))}
            />
            <Pager
              path={PATH}
              params={{ status, businessId }}
              offset={offset}
              shown={appointments.data.items.length}
              total={appointments.data.total}
              pageSize={SERVICES_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={appointments.reason} />
        )}
      </Panel>
      <Panel title="Booking rules in force" description="Global; a region row overrides it there.">
        {rules.ok ? (
          <Facts
            items={[
              ['Minimum notice', `${rules.data.appointmentRules.minNoticeMinutes} minutes`],
              ['Furthest ahead', `${rules.data.appointmentRules.maxDaysAhead} days`],
            ]}
          />
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={SERVICES_CONSOLES.appointments.keys}
        emptyMessage="services.appointment_rules is not in the catalogue this API serves."
      />
    </>
  );
}
