/**
 * A dedupe token for one composed message.
 *
 * `randomUUID` is not available in Hermes, and `Crypto.randomUUID` would mean
 * pulling in `expo-crypto` for a value that needs to be *unique*, not
 * unguessable: it never leaves the conversation and the server uses it only to
 * recognise a retry. Time plus randomness is the right amount of machinery.
 */
export function newClientToken(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
