/**
 * Who asked for this work, passed explicitly to every use case and to every port that leaves the process
 * (Mangopay, Kafka) so one id follows a request end to end. See docs/adr/0007-correlation-id.md.
 */
export interface RequestContext {
  /** X-Request-Id of the HTTP request: always a UUID (the interface layer guarantees it). */
  readonly requestId: string;
}
