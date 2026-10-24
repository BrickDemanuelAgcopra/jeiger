/**
 * Settings ▸ Help and support (TASK-094i over TASK-092g's
 * `/me/support-requests`; feature map §39 "support-tier routing (priority
 * queue SLA)", §38; the web's `/settings/support`, TASK-092i).
 *
 * ## What the member is told, and what they are not
 *
 * A request's **status** is theirs to read (waiting, being looked at, closed).
 * An agent answers by email or an existing conversation — §38's console has no
 * reply channel (PRD §12 q824) — so the screen says that rather than implying a
 * thread will appear here. A **priority** request says so; a deadline is shown
 * only where the queue promises one (`support.response_sla_hours` ships unset,
 * q820).
 *
 * ## The switch stops new requests, never the list
 *
 * `support_requests` is asked in the service, on filing only (P82b), so the
 * screen asks `/flags/evaluate` for itself (`myFlagsOf`, P87e) to decide
 * whether to draw the form, and always draws the list. The flag decides what
 * to draw; the write decides what happens, and a refusal is named by its
 * reason (403 `flag`, 409 `too_many_open`). A phone form has no `<form
 * action>` to reset, so a refusal keeps what somebody wrote for free (P88g).
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { CreateSupportRequestSchema, type SupportRequest } from '@jeiger/contracts';
import { Badge, Button, Card, Input, useTheme } from '@jeiger/ui-native';

import { Loading, Screen, ScreenHeader } from '@/components/Screen';
import { ApiError } from '@/lib/api/client';
import { myFlagsOf } from '@/lib/api/flags';
import { refusalOf } from '@/lib/api/refusal';
import { fileSupportRequest, mySupportRequests } from '@/lib/api/support';
import {
  SUPPORT_COPY,
  SUPPORT_STATUS_WORDS,
  supportRefusalSentence,
  supportTimesSentence,
} from '@/lib/settings-copy';

interface Reads {
  /** `null` when the list could not be read — never an empty list. */
  readonly requests: readonly SupportRequest[] | null;
  readonly open: boolean;
}

type FieldErrors = Partial<Record<'subject' | 'body', string>>;

export default function SupportScreen() {
  const theme = useTheme();
  const [reads, setReads] = useState<Reads | undefined>(undefined);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [filed, setFiled] = useState(false);
  const [sending, setSending] = useState(false);

  const read = useCallback(async () => {
    const [requests, flags] = await Promise.all([
      mySupportRequests().catch(() => null),
      myFlagsOf(['support_requests']),
    ]);
    setReads({ requests, open: flags.support_requests });
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const send = async () => {
    setProblem(null);
    setFiled(false);
    const parsed = CreateSupportRequestSchema.safeParse({ subject, body });
    if (!parsed.success) {
      const next: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if ((field === 'subject' || field === 'body') && next[field] === undefined) {
          next[field] = issue.message;
        }
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setSending(true);
    try {
      await fileSupportRequest(parsed.data);
      setSubject('');
      setBody('');
      setFiled(true);
      await read();
    } catch (caught) {
      if (caught instanceof ApiError && caught.fieldErrors.length > 0) {
        const next: FieldErrors = {};
        for (const entry of caught.fieldErrors) {
          if (entry.path === 'subject' || entry.path === 'body') next[entry.path] = entry.message;
        }
        setErrors(next);
      }
      const refusal = refusalOf(caught, SUPPORT_COPY.failed);
      setProblem(supportRefusalSentence(refusal.code) ?? refusal.message);
    } finally {
      setSending(false);
    }
  };

  if (reads === undefined) {
    return (
      <Screen testID="support-screen">
        <ScreenHeader title={SUPPORT_COPY.title} />
        <Loading />
      </Screen>
    );
  }

  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };
  const heading = { ...theme.type.h3, color: theme.colors.foreground };

  return (
    <Screen insetBottom testID="support-screen">
      <ScreenHeader title={SUPPORT_COPY.title} />
      <ScrollView
        testID="support-scroll"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <View style={{ gap: theme.space[2] }}>
          <Text style={heading} accessibilityRole="header">
            {SUPPORT_COPY.newHeading}
          </Text>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {SUPPORT_COPY.intro}
          </Text>
          {filed ? (
            <Text style={caption} accessibilityLiveRegion="polite" testID="support-filed">
              {SUPPORT_COPY.filed}
            </Text>
          ) : null}
          {reads.open ? (
            <View style={{ gap: theme.space[2] }} testID="support-form">
              <Input
                label={SUPPORT_COPY.subject}
                value={subject}
                onChangeText={setSubject}
                maxLength={200}
                error={errors.subject}
                testID="support-subject"
              />
              <Input
                label={SUPPORT_COPY.body}
                value={body}
                onChangeText={setBody}
                maxLength={5000}
                multiline
                numberOfLines={6}
                error={errors.body}
                testID="support-body"
              />
              {problem === null ? null : (
                <Text
                  accessibilityRole="alert"
                  style={{ ...theme.type.bodySm, color: theme.colors.danger }}
                  testID="support-problem"
                >
                  {problem}
                </Text>
              )}
              <Button loading={sending} onPress={() => void send()} testID="support-submit">
                {SUPPORT_COPY.submit}
              </Button>
            </View>
          ) : (
            <Text style={theme.type.bodySm} testID="support-closed">
              {SUPPORT_COPY.closed}
            </Text>
          )}
        </View>

        <View style={{ gap: theme.space[2] }}>
          <Text style={heading} accessibilityRole="header">
            {SUPPORT_COPY.listHeading}
          </Text>
          {reads.requests === null ? (
            <Text style={caption} testID="support-unreadable">
              {SUPPORT_COPY.unreadable}
            </Text>
          ) : reads.requests.length === 0 ? (
            <Text style={caption} testID="support-none">
              {SUPPORT_COPY.none}
            </Text>
          ) : (
            reads.requests.map((request) => (
              <Card variant="glass" key={request.id}>
                <View style={{ gap: theme.space[1] }} testID={`support-request-${request.id}`}>
                  <View
                    style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: theme.space[2],
                    }}
                  >
                    <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                      {request.subject}
                    </Text>
                    <Badge size="sm">{SUPPORT_STATUS_WORDS[request.status]}</Badge>
                    {request.tier === 'priority' ? (
                      <Badge size="sm" tone="uv">
                        {SUPPORT_COPY.priority}
                      </Badge>
                    ) : null}
                  </View>
                  <Text style={caption}>{supportTimesSentence(request)}</Text>
                </View>
              </Card>
            ))
          )}
          <Text style={caption}>{SUPPORT_COPY.howWeAnswer}</Text>
        </View>
      </ScrollView>
    </Screen>
  );
}
