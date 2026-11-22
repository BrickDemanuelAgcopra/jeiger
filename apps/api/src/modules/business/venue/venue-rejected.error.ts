/** A venue write refused for a reason its caller can act on (`BIZ-4`, `BIZ-8`). */
export class VenueRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'invalid' | 'too_large',
    message: string,
  ) {
    super(message);
    this.name = 'VenueRejectedError';
  }
}
