/**
 * `FinalizationRegistry`, where Hermes does not provide it (P73; PRD §12 q441).
 *
 * `@colyseus/schema` — pulled in by `@colyseus/sdk` — runs
 * `new FinalizationRegistry(...)` **at module scope** for its encoder's
 * `StateView` bookkeeping. The Hermes in React Native 0.86 on Android has no
 * `FinalizationRegistry`, so importing the SDK threw
 * "Property 'FinalizationRegistry' doesn't exist" — and because Expo Router
 * evaluates every route at startup, the Play route took the whole app down
 * with it. P63's `expo export` bundled it; only P73's first device run
 * executed it.
 *
 * A no-op registry is exact for this app: the registry only releases view ids
 * an *encoder* allocated, and a client decodes — it never creates a
 * `StateView`, so there is never anything to release. `register` and
 * `unregister` doing nothing is the documented worst case of the real thing
 * (the engine may never call the callback). Installed only where missing, so
 * an engine that gains it keeps its own.
 *
 * Imported for its side effect, first, by `use-rps-room.ts` — before the SDK.
 */

/** Takes (and ignores) the cleanup callback through the default constructor. */
class NoopFinalizationRegistry<T> {
  register(_target: object, _held: T, _token?: object): void {}

  unregister(_token: object): boolean {
    return false;
  }
}

const scope = globalThis as { FinalizationRegistry?: unknown };
if (typeof scope.FinalizationRegistry === 'undefined') {
  scope.FinalizationRegistry = NoopFinalizationRegistry;
}
