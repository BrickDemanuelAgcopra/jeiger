/**
 * `jeiger://projects/new` — a new quote request (TASK-094f · `SVC-1`, feature
 * map §21 row 1 "Consumer": "dynamic form, AI service suggestion, save"; the
 * web's `/projects/new`).
 *
 * ## Two steps, and the parameters hold the choice between them
 *
 * First the kind of job (`?category=`), because the questions are the
 * category's — the most specific active questionnaire on its ancestor path.
 * Then the request itself, saved as a draft; photos and sending happen on the
 * draft's own screen, because a photo is uploaded *against* the project and the
 * project has to exist first.
 *
 * ## The suggestion proposes; the person chooses
 *
 * `POST /services/suggest` answers categories best first; pressing one chooses
 * it, and a job that fits none is still one the list below can file. What was
 * typed to be suggested a category starts the description on the next step —
 * held in this screen's memory, never in the parameters (a description in a
 * route is a description in every log line).
 *
 * ## From a business page
 *
 * `?business=` is the listing whose Request Quote opened this. It preselects
 * that listing's primary category and rides through to the draft, whose Send
 * panel offers it — it decides nothing: whether that business takes the
 * request is the API's answer at the send.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ForumCategoryOption, ServiceSuggestions } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { Chip } from '@/components/restaurant/parts';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { ProjectForm } from '@/components/services/ProjectForm';
import { business as listing } from '@/lib/api/discovery';
import { refusalOf } from '@/lib/api/refusal';
import {
  createProject,
  questionnaire,
  serviceCategory,
  serviceCategoryOptions,
  serviceCities,
  suggestCategory,
} from '@/lib/api/services';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { serviceRefusalSentence } from '@/lib/services-copy';
import { projectScreenPath, readIdParam } from '@/lib/services-routes';

export default function NewProjectScreen() {
  const params = useLocalSearchParams<{ business?: string; category?: string }>();
  const businessId = readIdParam(params.business);
  const categoryId = readIdParam(params.category);
  // What was typed to be suggested a category, for the description on step two.
  const [described, setDescribed] = useState<string | undefined>(undefined);

  return (
    <Screen testID="new-project-screen">
      <ScreenHeader
        title="Request a quote"
        subtitle="Describe the job once and let businesses answer with a price."
      />
      {categoryId === undefined ? (
        <CategoryStep
          businessId={businessId}
          onChosen={(id, typed) => {
            setDescribed(typed);
            router.setParams({ category: id });
          }}
        />
      ) : (
        <FormStep
          categoryId={categoryId}
          businessId={businessId}
          described={described}
          onChangeCategory={() => router.setParams({ category: '' })}
        />
      )}
    </Screen>
  );
}

/* ------------------------------------------------ step one: the kind of job */

interface Choices {
  readonly options: readonly ForumCategoryOption[];
  readonly businessName: string | null;
  readonly preselected: string | null;
}

function CategoryStep({
  businessId,
  onChosen,
}: {
  readonly businessId: string | undefined;
  readonly onChosen: (categoryId: string, described: string | undefined) => void;
}): React.JSX.Element {
  const theme = useTheme();
  const load = useCallback(async (): Promise<Choices> => {
    const [options, from] = await Promise.all([
      serviceCategoryOptions(),
      businessId === undefined ? Promise.resolve(null) : listing(businessId).catch(() => null),
    ]);
    return {
      options,
      businessName: from?.name ?? null,
      preselected: from?.primaryCategoryId ?? null,
    };
  }, [businessId]);
  const read = useDatingRead(load);
  const [description, setDescription] = useState('');
  const [suggestions, setSuggestions] = useState<ServiceSuggestions | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }
  const { options, businessName, preselected } = read.value;
  const selected = chosen ?? preselected;
  const typed = description.trim().length === 0 ? undefined : description.trim();

  const suggest = async (): Promise<void> => {
    setSuggesting(true);
    setProblem(null);
    try {
      setSuggestions(await suggestCategory(description.trim()));
    } catch (caught) {
      const refusal = refusalOf(caught, 'No suggestion could be made.');
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
    } finally {
      setSuggesting(false);
    }
  };

  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <ScrollView
      contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}
      keyboardShouldPersistTaps="handled"
    >
      {businessName === null ? null : (
        <Text style={caption} testID="project-for-business">
          {`This request will be offered to ${businessName}.`}
        </Text>
      )}
      <Input
        label="What do you need done?"
        hint="A sentence is enough — we suggest the kind of job from it."
        value={description}
        onChangeText={setDescription}
        multiline
        maxLength={5000}
        testID="project-describe"
      />
      <Button
        variant="secondary"
        loading={suggesting}
        disabled={description.trim().length < 3}
        onPress={() => void suggest()}
        testID="project-suggest"
      >
        Suggest a kind of job
      </Button>
      {problem === null ? null : (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
          {problem}
        </Text>
      )}
      {suggestions === null ? null : suggestions.suggestions.length === 0 ? (
        <Text style={caption} testID="project-no-suggestion">
          Nothing matched — choose the kind of job below.
        </Text>
      ) : (
        <View style={{ gap: theme.space[2] }} testID="project-suggestions">
          <Text style={caption}>
            {suggestions.aiAvailable
              ? 'Suggested from your description:'
              : 'Kinds of job whose names match:'}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
            {suggestions.suggestions.map((suggestion) => (
              <Chip
                key={suggestion.categoryId}
                label={suggestion.name}
                selected={selected === suggestion.categoryId}
                onPress={() => setChosen(suggestion.categoryId)}
                testID={`project-suggestion-${suggestion.categoryId}`}
              />
            ))}
          </View>
        </View>
      )}

      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>Kind of job</Text>
        {options.length === 0 ? (
          <Text style={caption} testID="project-no-categories">
            No kinds of job are listed yet.
          </Text>
        ) : (
          options.map((option) => (
            <View key={option.id} style={{ paddingLeft: option.depth * theme.space[4] }}>
              <Chip
                label={option.name}
                selected={selected === option.id}
                onPress={() => setChosen(option.id)}
                testID={`project-category-${option.id}`}
              />
            </View>
          ))
        )}
      </View>

      <Button
        disabled={selected === null}
        onPress={() => {
          if (selected !== null) onChosen(selected, typed);
        }}
        testID="project-continue"
      >
        Continue
      </Button>
    </ScrollView>
  );
}

/* ------------------------------------------------------- step two: the form */

interface FormReads {
  readonly category: { readonly id: string; readonly name: string } | null;
  readonly questions: Awaited<ReturnType<typeof questionnaire>>;
  readonly cities: Awaited<ReturnType<typeof serviceCities>>;
  readonly businessName: string | null;
}

function FormStep({
  categoryId,
  businessId,
  described,
  onChangeCategory,
}: {
  readonly categoryId: string;
  readonly businessId: string | undefined;
  readonly described: string | undefined;
  readonly onChangeCategory: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const load = useCallback(async (): Promise<FormReads> => {
    // The owner's own read decides the kind of job, not the picker's list (P94c).
    const [category, questions, cities, from] = await Promise.all([
      serviceCategory(categoryId),
      questionnaire(categoryId),
      serviceCities(),
      businessId === undefined ? Promise.resolve(null) : listing(businessId).catch(() => null),
    ]);
    return { category, questions, cities, businessName: from?.name ?? null };
  }, [categoryId, businessId]);
  const read = useDatingRead(load);

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }
  const { category, questions, cities, businessName } = read.value;

  return (
    <ScrollView
      contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}
      keyboardShouldPersistTaps="handled"
    >
      {businessName === null ? null : (
        <Text
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          testID="project-for-business"
        >
          {`This request will be offered to ${businessName}.`}
        </Text>
      )}
      <Button variant="ghost" size="sm" onPress={onChangeCategory} testID="change-category">
        Change the kind of job
      </Button>
      {category === null ? (
        <Text style={theme.type.body} testID="project-category-gone">
          That kind of job is no longer listed. Choose another.
        </Text>
      ) : (
        <ProjectForm
          // Keyed on what makes it a different form: its category and its questions.
          key={`${category.id}:${questions.map((question) => question.key).join(',')}`}
          categoryId={category.id}
          categoryName={category.name}
          questions={questions}
          cities={cities}
          initialDescription={described}
          onSave={async (body) => {
            const saved = await createProject(body);
            router.replace(projectScreenPath(saved.id, { business: businessId, done: 'saved' }));
          }}
        />
      )}
    </ScrollView>
  );
}
