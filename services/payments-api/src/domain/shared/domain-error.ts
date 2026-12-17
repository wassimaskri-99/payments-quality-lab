/** A business rule was broken. Domain code throws only this; outer layers translate it. */
export class DomainError extends Error {
  constructor(
    readonly rule: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
