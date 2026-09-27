/**
 * `jeiger://projects/:projectId/edit` — rewrite a draft (TASK-094f · `SVC-1`;
 * the web's `/projects/:id?edit=1`).
 *
 * Only a draft is edited (`serviceProjectActions` offers `edit` on nothing
 * else): once sent, a business has read it, and a change goes out as an
 * update instead. The form is the new-request form over the saved values; the
 * questions are **today's** for the category (the API re-checks the answers
 * against them), falling back to the ones the draft was written against when
 * the category has none now. The photos travel unchanged — they are managed on
 * the request's own screen.
 */

import { useCallback } from 'react';
import { ScrollView, Text } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { serviceCityOfProject, serviceProjectActions } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { ProjectForm } from '@/components/services/ProjectForm';
import { isRefused } from '@/lib/api/refusal';
import {
  myProject,
  questionnaire,
  serviceCategory,
  serviceCities,
  updateProject,
} from '@/lib/api/services';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { projectScreenPath, readIdParam } from '@/lib/services-routes';

export default function EditProjectScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ projectId: string; business?: string }>();
  const businessId = readIdParam(params.business);

  const load = useCallback(async () => {
    const project = await myProject(params.projectId);
    if (project === null || isRefused(project)) return { project, extra: null };
    const [category, asked, cities] = await Promise.all([
      serviceCategory(project.categoryId),
      questionnaire(project.categoryId),
      serviceCities(),
    ]);
    return { project, extra: { category, asked, cities } };
  }, [params.projectId]);
  const read = useDatingRead(load);

  if (read.value === undefined) {
    return (
      <Screen testID="edit-project-screen">
        <ScreenHeader title="Edit your request" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { project, extra } = read.value;
  if (
    project === null ||
    isRefused(project) ||
    extra === null ||
    !serviceProjectActions(project.status).includes('edit')
  ) {
    return (
      <Screen testID="edit-project-screen">
        <ScreenHeader title="Edit your request" />
        <Text style={{ ...theme.type.body, padding: theme.space[4] }} testID="edit-unavailable">
          {project !== null && isRefused(project)
            ? project.message
            : 'Only a request that has not been sent can be edited. Send an update instead.'}
        </Text>
      </Screen>
    );
  }

  const questions = extra.asked.length > 0 ? extra.asked : project.questions;

  return (
    <Screen testID="edit-project-screen">
      <ScreenHeader title="Edit your request" />
      <ScrollView
        contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}
        keyboardShouldPersistTaps="handled"
      >
        <ProjectForm
          key={project.updatedAt}
          categoryId={project.categoryId}
          categoryName={extra.category?.name ?? 'A kind of job no longer listed'}
          questions={questions}
          cities={extra.cities}
          initial={project}
          initialCityId={serviceCityOfProject(extra.cities, project)}
          onSave={async (body) => {
            await updateProject(project.id, body);
            router.replace(projectScreenPath(project.id, { business: businessId, done: 'saved' }));
          }}
        />
      </ScrollView>
    </Screen>
  );
}
