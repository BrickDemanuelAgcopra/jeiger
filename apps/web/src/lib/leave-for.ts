/**
 * Hand this tab to another origin — a provider's ordering page (P98c).
 *
 * A module of its own so a component test can see the hand-off: jsdom's
 * `window.location.assign` is unforgeable and cannot be spied on.
 */
export function leaveFor(url: string): void {
  window.location.assign(url);
}
