/**
 * Create a group (`GRP-1`, feature map §10 "Create/edit" and "Submit").
 *
 * The form submits to `POST /groups`, which lands the group `pending` for the
 * approval queue and makes the creator its Primary Organizer; the action then
 * opens the new group's console, whose overview says what "pending" means.
 *
 * Nothing here pre-checks `groups.max`. The entitlement pipeline is the API's,
 * and the refusal — reason `plan`, which on a fresh deployment is every
 * request (q219) — comes back through the form in words.
 *
 * The cover image and albums are not on this form: a `group` media item needs
 * a group id to belong to, so they are added in the console after creation.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { CreateGroupForm } from '@/components/groups/group-forms';
import { PageHeader } from '@/components/panel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.create');
  return { title: t('title') };
}

export default async function NewGroupPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('groups.create');

  return (
    <main id="main" className="mx-auto w-full max-w-3xl space-y-6 px-4 py-12">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <CreateGroupForm csrfField={<CsrfField />} />
    </main>
  );
}
