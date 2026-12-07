/** A secret account filled in wrong: answered as a 400 with this message, not reported as a server error. */
export class SecretAccountInputError extends Error {
  readonly expose = true;
  readonly status = 400;
}
