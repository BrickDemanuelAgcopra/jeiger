'use client';

/**
 * The door (`RSVP-3`; P86c · TASK-086c; feature map §14 row 4,
 * Business/Organizer column "Scan/check-in … manual *and* bulk … the door
 * list"; ADR-103 §5–§7).
 *
 * ## The camera is an accelerator, the field is the control
 *
 * A scan is `POST /events/:id/check-ins` with the token off the attendee's
 * screen, and the token is all it is — so the field that takes a typed code is
 * the whole feature and the camera only fills it in. `BarcodeDetector` is a
 * Chromium API and nothing else implements it; where it is missing the door
 * still works, and where it is present the field is still there, because a
 * camera that will not focus at a dark door is a common event and a queue is
 * not the place to discover the fallback does not exist.
 *
 * Every keyboard path, every screen-reader path and the end-to-end spec go
 * through the field — which is also P62's rule about the RPS arena: the
 * controls must not depend on the renderer.
 *
 * ## Nothing here decides whether the door is open
 *
 * `scannerOpen` and the two instants are the API's, computed by `checkInWindow`
 * from the event's **end** (PRD §12 q637). A scan outside the window is refused
 * there whatever this screen drew, so the screen says what the server said and
 * never predicts it.
 *
 * ## `null` attendance is "nobody has said"
 *
 * It is not a no-show, and no control here writes one by omission: marking is
 * explicit, and clearing writes `null` and an `undone` row to the history (PRD
 * §12 q643).
 */

import {
  useActionState,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input } from '@jeiger/ui';
import type { AttendanceList, AttendanceRow, AttendanceStatus } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import type { ActionResult } from '@/actions/action-result';
import { markAttendance, scanAttendeeCode } from '@/actions/attendance.actions';
import { EventFields } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { CHECK_IN_REFUSALS, looksScannable } from '@/lib/attendance-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

export function DoorConsole({
  csrf,
  eventId,
  list,
  locale,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly list: AttendanceList;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.door');
  const router = useRouter();
  const [selected, setSelected] = useState<readonly string[]>([]);

  const refresh = useCallback(() => {
    setSelected([]);
    router.refresh();
  }, [router]);

  return (
    <div className="flex flex-col gap-8">
      <ScanPanel csrf={csrf} eventId={eventId} open={list.scannerOpen} onScanned={refresh} />

      <section aria-labelledby="door-list-heading" className={glassPanel({ className: 'gap-3' })}>
        <h2 id="door-list-heading" className="type-h3">
          {t('listHeading')}
        </h2>
        <dl className="grid grid-cols-3 gap-2" data-testid="door-counts">
          <Figure label={t('checkedIn')} value={list.checkedInCount} testId="count-in" />
          <Figure label={t('noShows')} value={list.noShowCount} testId="count-no-show" />
          <Figure label={t('undecided')} value={list.undecidedCount} testId="count-undecided" />
        </dl>

        <MarkForm
          csrf={csrf}
          eventId={eventId}
          rows={list.rows}
          selected={selected}
          onToggle={(userId) =>
            setSelected((current) =>
              current.includes(userId)
                ? current.filter((value) => value !== userId)
                : [...current, userId],
            )
          }
          onDone={refresh}
          locale={locale}
        />
      </section>
    </div>
  );
}

function Figure({
  label,
  value,
  testId,
}: {
  readonly label: string;
  readonly value: number;
  readonly testId: string;
}): React.JSX.Element {
  return (
    <div className="rounded-md border border-border p-3">
      <dt className="text-xs text-foreground-muted">{label}</dt>
      <dd className="type-h3 tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

/* ------------------------------------------------------------------ the scan */

function ScanPanel({
  csrf,
  eventId,
  open,
  onScanned,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly open: boolean;
  readonly onScanned: () => void;
}): React.JSX.Element {
  const t = useTranslations('events.door');
  const fieldId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(scanAttendeeCode, { resetOnSuccess: true });
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (result?.ok === true) {
      if (inputRef.current !== null) inputRef.current.value = '';
      onScanned();
    }
  }, [result, onScanned]);

  /** The camera fills the field and submits; everything else is the field. */
  const onDetected = useCallback((token: string) => {
    if (inputRef.current === null || !looksScannable(token)) return;
    if (inputRef.current.value === token) return;
    inputRef.current.value = token;
    formRef.current?.requestSubmit();
  }, []);

  return (
    <section aria-labelledby="scan-heading" className={glassPanel({ className: 'gap-3' })}>
      <h2 id="scan-heading" className="type-h3">
        {t('scanHeading')}
      </h2>
      <p className="text-sm text-foreground-muted" data-testid="scanner-state">
        {open ? t('windowOpen') : t('windowShut')}
      </p>

      <form ref={formRef} {...formActionForm} className="flex flex-col gap-2">
        <EventFields csrf={csrf} eventId={eventId} />
        <Input
          ref={inputRef}
          id={fieldId}
          name="token"
          label={t('codeLabel')}
          hint={t('codeHint')}
          autoComplete="off"
          spellCheck={false}
          containerClassName="max-w-md"
          data-testid="scan-token"
        />
        <Button type="submit" size="sm" loading={pending} data-testid="scan-submit">
          {t('check')}
        </Button>
      </form>

      {result?.ok === true ? (
        <output className="block text-sm text-success" data-testid="scan-result">
          {t('checkedInPerson', { name: result.data.displayName ?? t('someone') })}
        </output>
      ) : (
        <ScanRefusal result={result} />
      )}

      <CameraScanner onDetected={onDetected} />
    </section>
  );
}

function ScanRefusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.door');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(CHECK_IN_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="scan-refusal">
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}

/* ---------------------------------------------------------------- the camera */

interface DetectedBarcode {
  readonly rawValue: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<readonly DetectedBarcode[]>;
}

type BarcodeDetectorCtor = new (options: { formats: readonly string[] }) => BarcodeDetectorLike;

function barcodeDetector(): BarcodeDetectorCtor | undefined {
  return (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
}

/**
 * Whether this browser can scan at all, read through `useSyncExternalStore`.
 *
 * `BarcodeDetector` and `getUserMedia` do not exist on the server, so the
 * answer differs between the server render and the first client one — which
 * is exactly what the third argument is for. Setting it from an effect would
 * be a second render nobody asked for, and the preference stores P62 built
 * read their environment the same way.
 */
const NEVER_CHANGES = (): (() => void) => () => undefined;

function useCanScan(): boolean {
  return useSyncExternalStore(
    NEVER_CHANGES,
    () => barcodeDetector() !== undefined && navigator.mediaDevices?.getUserMedia !== undefined,
    () => false,
  );
}

/**
 * The optional half.
 *
 * Three things have to be true before a camera appears: the browser has
 * `BarcodeDetector` (Chromium only), `getUserMedia` exists, and the person
 * presses the button — which is what raises the permission prompt, so nobody
 * is asked for a camera by a page merely rendering. `Permissions-Policy` must
 * also grant `camera=(self)`, and until this task it did not: a denied policy
 * makes `getUserMedia` reject with no console entry and no prompt, which is
 * exactly the silent failure P83d found on the microphone and geolocation.
 */
export function CameraScanner({
  onDetected,
}: {
  readonly onDetected: (token: string) => void;
}): React.JSX.Element | null {
  const t = useTranslations('events.door');
  const videoRef = useRef<HTMLVideoElement>(null);
  const [running, setRunning] = useState(false);
  /*
   * A boolean rather than a message, so the effect does not depend on `t`.
   * An effect that closes over the translator restarts whenever the translator
   * identity changes — which would tear the camera down and put the permission
   * prompt up again mid-shift. The wording is chosen at render (P62's rule
   * about reading a caller's callback through a ref, applied to copy).
   */
  const [cameraFailed, setCameraFailed] = useState(false);
  const supported = useCanScan();

  useEffect(() => {
    if (!running) return;
    const ctor = barcodeDetector();
    if (ctor === undefined) return;

    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let stopped = false;
    const detector = new ctor({ formats: ['qr_code'] });

    const start = async (): Promise<void> => {
      try {
        const opened = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        /*
         * Stop it here, not only in the cleanup. `stream` is assigned when the
         * promise resolves, so a cleanup that ran while the permission prompt
         * was still open saw `undefined` and left the camera on — the light
         * stays lit after the person navigates away.
         */
        if (stopped) {
          for (const track of opened.getTracks()) track.stop();
          return;
        }
        stream = opened;
        const video = videoRef.current;
        if (video === null) return;
        video.srcObject = stream;
        await video.play();
        timer = setInterval(() => {
          void (async () => {
            try {
              const codes = await detector.detect(video);
              const first = codes[0];
              if (first !== undefined) onDetected(first.rawValue);
            } catch {
              // A frame that cannot be decoded is the ordinary case, not an error.
            }
          })();
        }, 400);
      } catch {
        // A refused or absent camera is a missing accelerator, never a broken
        // door: the field below it still takes a typed code.
        if (stopped) return;
        setCameraFailed(true);
        setRunning(false);
      }
    };
    void start();

    return () => {
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
  }, [running, onDetected]);

  if (!supported) return null;

  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="self-start"
        aria-pressed={running}
        data-testid="camera-toggle"
        onClick={() => {
          setCameraFailed(false);
          setRunning((value) => !value);
        }}
      >
        {running ? t('cameraStop') : t('cameraStart')}
      </Button>
      {cameraFailed ? (
        <p role="alert" className="text-sm text-foreground-muted">
          {t('cameraUnavailable')}
        </p>
      ) : null}
      {running ? (
        // Decorative: the field beside it carries the value and the label.
        // eslint-disable-next-line jsx-a11y/media-has-caption -- a live camera preview has no track
        <video
          ref={videoRef}
          muted
          playsInline
          aria-hidden="true"
          className="h-48 w-full max-w-md rounded-md bg-surface-muted object-cover"
        />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------- the door list */

function MarkForm({
  csrf,
  eventId,
  rows,
  selected,
  onToggle,
  onDone,
  locale,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly rows: readonly AttendanceRow[];
  readonly selected: readonly string[];
  readonly onToggle: (userId: string) => void;
  readonly onDone: () => void;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.door');
  const [result, formAction, pending] = useActionState(markAttendance, undefined);

  useEffect(() => {
    if (result?.ok === true) onDone();
  }, [result, onDone]);

  if (rows.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('nobody')}</p>;
  }

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <EventFields csrf={csrf} eventId={eventId} />
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li
            key={row.userId}
            className="flex flex-wrap items-center gap-3 rounded-md border border-border px-3 py-2"
            data-testid="door-row"
          >
            <label className="flex flex-1 items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="userId"
                value={row.userId}
                checked={selected.includes(row.userId)}
                onChange={() => onToggle(row.userId)}
              />
              <span className="font-medium">{row.displayName ?? t('someone')}</span>
              {row.guests > 0 ? (
                <span className="text-foreground-muted">{t('plusGuests', { n: row.guests })}</span>
              ) : null}
            </label>
            <Badge size="sm" data-testid="door-row-status">
              {row.attendance === null
                ? t('status.undecided')
                : t(`status.${row.attendance satisfies AttendanceStatus}`)}
            </Badge>
            {row.attendanceAt === null ? null : (
              <span className="font-mono text-xs text-foreground-muted">
                {new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(
                  new Date(row.attendanceAt),
                )}
              </span>
            )}
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          name="status"
          value="checked_in"
          size="sm"
          loading={pending}
          disabled={selected.length === 0}
          data-testid="mark-in"
        >
          {t('markIn', { n: selected.length })}
        </Button>
        <Button
          type="submit"
          name="status"
          value="no_show"
          variant="secondary"
          size="sm"
          disabled={selected.length === 0}
          data-testid="mark-no-show"
        >
          {t('markNoShow', { n: selected.length })}
        </Button>
        {/*
         * Clearing writes `null` and an `undone` row to the history. It is an
         * organizer correcting a mistake, never a way to erase a check-in:
         * `event_check_ins` keeps both entries.
         */}
        <Button
          type="submit"
          name="status"
          value=""
          variant="ghost"
          size="sm"
          disabled={selected.length === 0}
          data-testid="mark-clear"
        >
          {t('markClear', { n: selected.length })}
        </Button>
      </div>
      <FormError result={result} />
    </form>
  );
}
