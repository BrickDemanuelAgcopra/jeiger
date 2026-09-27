/**
 * The Request-a-Quote form (TASK-094f · `SVC-1`, feature map §21 row 1:
 * "dynamic form … save"; the web's `project-form.tsx`).
 *
 * ## The body is the contracts', not this screen's
 *
 * Every control is held as the string a web control would hold, and the body
 * is `serviceProjectWriteOf` over them — the one conversion the web's action
 * uses too: which city pin becomes the coordinates, how a typed budget becomes
 * minor units without a float, what an unconvertible amount turns into. The
 * body is parsed with `ServiceProjectWriteSchema` before it is sent, so a
 * missing title or city is refused on its field here, and the API's own
 * refusal — an answer, a category — lands on its control too
 * (`serviceFieldErrorsOf` → `serviceProjectControlOf`).
 *
 * ## A refusal keeps what was typed
 *
 * A phone form has no `<form action>` to reset it; the only thing to get right
 * is that nothing here clears state on failure (P88g).
 *
 * ## The place is a city, and the label is what a business reads
 *
 * The coordinates are the chosen city's centroid (PRD §12 q844) and are never
 * shown to a business (q522). The label defaults to the city's name and may be
 * narrowed ("Camden, NW1").
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  SERVICE_PROJECT_TIMINGS,
  ServiceProjectWriteSchema,
  currencyDigits,
  minorToMajorString,
  serviceAnswerToInput,
  serviceFieldErrorsOf,
  serviceProjectControlOf,
  serviceProjectWriteOf,
  type ServiceProject,
  type ServiceProjectFormValues,
  type ServiceProjectTiming,
  type ServiceQuestion,
} from '@jeiger/contracts';
import { Button, Checkbox, Input, Select, useTheme } from '@jeiger/ui-native';

import { Chip } from '@/components/restaurant/parts';
import { DateOnlyField, QuestionField } from '@/components/services/QuestionField';
import { ApiError } from '@/lib/api/client';
import { refusalOf } from '@/lib/api/refusal';
import type { ServiceCity } from '@/lib/api/services';
import { TIMING_LABEL, serviceRefusalSentence } from '@/lib/services-copy';

/** The form's controls, keyed by the names the API's field paths map onto. */
type Errors = Readonly<Record<string, string>>;

/** Every field error a failed save carries, by control name. */
export function projectFormErrorsOf(caught: unknown): Errors {
  if (!(caught instanceof ApiError)) return {};
  const errors: Record<string, string> = {};
  for (const error of [
    ...caught.fieldErrors,
    ...serviceFieldErrorsOf(caught.envelope.details, caught.message),
  ]) {
    errors[serviceProjectControlOf(error.path)] ??= error.message;
  }
  return errors;
}

/** The first message per control from a schema refusal, by control name. */
function schemaErrorsOf(issues: readonly { path: PropertyKey[]; message: string }[]): Errors {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    errors[serviceProjectControlOf(issue.path.map(String).join('.'))] ??= issue.message;
  }
  return errors;
}

function initialValues(
  categoryId: string,
  questions: readonly ServiceQuestion[],
  initial: ServiceProject | undefined,
  initialCityId: string | undefined,
  cities: readonly ServiceCity[],
): ServiceProjectFormValues {
  const currency = initial?.budget?.currency ?? '';
  const digits = currency.length === 3 ? currencyDigits(currency) : 2;
  const major = (minor: number | null | undefined): string =>
    minor === null || minor === undefined ? '' : minorToMajorString(minor, digits);
  const city = cities.find((candidate) => candidate.id === initialCityId);
  return {
    categoryId,
    title: initial?.title ?? '',
    description: initial?.description ?? '',
    answers: Object.fromEntries(
      questions.map((question) => [
        question.key,
        serviceAnswerToInput(initial?.answers[question.key]),
      ]),
    ),
    timing: initial?.timing ?? 'flexible',
    desiredDate: initial?.desiredDate ?? '',
    budgetMin: major(initial?.budget?.minMinor),
    budgetMax: major(initial?.budget?.maxMinor),
    currency: currency === '' ? (city?.currency ?? '') : currency,
    cityId: initialCityId ?? '',
    locationLabel: initial?.locationLabel ?? city?.name ?? '',
    nearbyOptIn: initial?.nearbyOptIn ?? false,
  };
}

export function ProjectForm({
  categoryId,
  categoryName,
  questions,
  cities,
  initial,
  initialCityId,
  initialDescription,
  onSave,
}: {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly questions: readonly ServiceQuestion[];
  readonly cities: readonly ServiceCity[];
  /** The draft being edited, or `undefined` for a new request. */
  readonly initial?: ServiceProject | undefined;
  readonly initialCityId?: string | undefined;
  /** What was typed to be suggested a category, as the start of the description. */
  readonly initialDescription?: string | undefined;
  /** Sends the parsed body; throws the API's refusal. */
  readonly onSave: (body: unknown) => Promise<void>;
}): React.JSX.Element {
  const theme = useTheme();
  const [values, setValues] = useState<ServiceProjectFormValues>(() => {
    const start = initialValues(categoryId, questions, initial, initialCityId, cities);
    return initial === undefined && initialDescription !== undefined
      ? { ...start, description: initialDescription }
      : start;
  });
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof ServiceProjectFormValues>(
    key: K,
    value: ServiceProjectFormValues[K],
  ): void => setValues((current) => ({ ...current, [key]: value }));

  const chooseCity = (cityId: string): void => {
    const city = cities.find((candidate) => candidate.id === cityId);
    setValues((current) => ({
      ...current,
      cityId,
      // Re-seeded with the city's name and currency, as the web's keyed inputs are.
      locationLabel: city?.name ?? current.locationLabel,
      currency: initial?.budget?.currency ?? city?.currency ?? current.currency,
    }));
  };

  const save = async (): Promise<void> => {
    setProblem(null);
    setErrors({});
    const body = serviceProjectWriteOf(values, questions, cities, initial?.photoMediaIds ?? []);
    const parsed = ServiceProjectWriteSchema.safeParse(body);
    if (!parsed.success) {
      setErrors(schemaErrorsOf(parsed.error.issues));
      setProblem('Some details need attention.');
      return;
    }
    setBusy(true);
    try {
      await onSave(parsed.data);
    } catch (caught) {
      const refusal = refusalOf(caught, 'That request could not be saved.');
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
      setErrors(projectFormErrorsOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const muted = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <View style={{ gap: theme.space[4] }} testID="project-form">
      <Text style={theme.type.bodySm} testID="project-form-category">
        {`Kind of job: ${categoryName}`}
      </Text>
      <Input
        label="Title"
        hint="A few words a business can scan — “Fix a leaking kitchen tap”."
        value={values.title}
        onChangeText={(text) => set('title', text)}
        maxLength={120}
        {...(errors['title'] === undefined ? {} : { error: errors['title'] })}
        testID="project-title"
      />
      <Input
        label="Describe the job"
        hint="What needs doing, what you have already tried, anything a business should know."
        value={values.description}
        onChangeText={(text) => set('description', text)}
        multiline
        maxLength={5000}
        {...(errors['description'] === undefined ? {} : { error: errors['description'] })}
        testID="project-description"
      />

      {questions.length === 0 ? null : (
        <View style={{ gap: theme.space[3] }} testID="project-questions">
          <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
            A few questions about the job
          </Text>
          {questions.map((question) => (
            <QuestionField
              key={question.key}
              question={question}
              values={values.answers[question.key] ?? []}
              onChange={(next) =>
                setValues((current) => ({
                  ...current,
                  answers: { ...current.answers, [question.key]: next },
                }))
              }
              error={errors[`answers.${question.key}`]}
            />
          ))}
        </View>
      )}

      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>When</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {SERVICE_PROJECT_TIMINGS.map((timing: ServiceProjectTiming) => (
            <Chip
              key={timing}
              label={TIMING_LABEL[timing]}
              selected={values.timing === timing}
              onPress={() => set('timing', timing)}
              testID={`project-timing-${timing}`}
            />
          ))}
        </View>
        {values.timing === 'on_date' ? (
          <DateOnlyField
            label="Date"
            value={values.desiredDate === '' ? null : values.desiredDate}
            onChange={(date) => set('desiredDate', date ?? '')}
            testID="project-date"
          />
        ) : null}
        {errors['desiredDate'] === undefined ? null : (
          <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>
            {errors['desiredDate']}
          </Text>
        )}
      </View>

      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
          Budget (optional)
        </Text>
        <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
          <View style={{ flex: 1 }}>
            <Input
              label="From"
              value={values.budgetMin}
              onChangeText={(text) => set('budgetMin', text)}
              keyboardType="decimal-pad"
              mono
              {...(errors['budgetMin'] === undefined ? {} : { error: errors['budgetMin'] })}
              testID="project-budget-min"
            />
          </View>
          <View style={{ flex: 1 }}>
            <Input
              label="Up to"
              value={values.budgetMax}
              onChangeText={(text) => set('budgetMax', text)}
              keyboardType="decimal-pad"
              mono
              {...(errors['budgetMax'] === undefined ? {} : { error: errors['budgetMax'] })}
              testID="project-budget-max"
            />
          </View>
          <View style={{ width: 88 }}>
            <Input
              label="Currency"
              value={values.currency}
              onChangeText={(text) => set('currency', text)}
              autoCapitalize="characters"
              maxLength={3}
              {...(errors['currency'] === undefined ? {} : { error: errors['currency'] })}
              testID="project-currency"
            />
          </View>
        </View>
      </View>

      <View style={{ gap: theme.space[1] }}>
        {cities.length === 0 ? (
          <Text style={theme.type.bodySm} testID="project-no-cities">
            No cities are listed yet.
          </Text>
        ) : (
          <Select
            label="Where is the job?"
            hint="Used to reach businesses nearby. Businesses see only the area below, never a point on a map."
            placeholder="Choose a city…"
            options={cities.map((city) => ({ value: city.id, label: city.name }))}
            value={values.cityId === '' ? undefined : values.cityId}
            onChange={chooseCity}
            testID="project-city"
          />
        )}
        {errors['cityId'] === undefined ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.caption, color: theme.colors.danger }}
            testID="project-city-error"
          >
            {errors['cityId']}
          </Text>
        )}
      </View>
      <Input
        label="Area businesses see"
        hint="A town or a district — “Camden, NW1”. Not your address."
        value={values.locationLabel}
        onChangeText={(text) => set('locationLabel', text)}
        maxLength={200}
        {...(errors['locationLabel'] === undefined ? {} : { error: errors['locationLabel'] })}
        testID="project-location-label"
      />
      <Checkbox
        checked={values.nearbyOptIn}
        onChange={(checked) => set('nearbyOptIn', checked)}
        label="Let businesses nearby find this request"
        description="Matching businesses in your area can ask to quote once it is sent."
        testID="project-nearby"
      />

      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.danger }}
          testID="project-problem"
        >
          {problem}
        </Text>
      )}
      <Text style={muted}>Photos are added on the next screen, once the request is saved.</Text>
      <Button loading={busy} onPress={() => void save()} testID="project-save">
        {initial === undefined ? 'Save draft' : 'Save changes'}
      </Button>
    </View>
  );
}
