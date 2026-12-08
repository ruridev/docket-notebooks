// Providers: where a summary is written. Each one has
//   kind, usesLocalMemory (whether the memory check applies by default),
//   check()             throws a ProviderError when it can't be called right now
//   countTokens(text)   a token count, or null when the provider can't count (an estimate is used)
//   call({ system, user, schema, maxTokens, timeoutMs, signal }) -> { json, raw, model, usage: { input, output } }
// Errors are sorted the way the processor treats them:
//   infra      the server or the CLI is not there (not counted as a try; the processor waits)
//   transient  a timeout, a server error, an answer in the wrong shape (counted, tried again later)
//   permanent  will not work however often it is tried
import { createFake } from './fake.js';

export { ProviderError } from './error.js';

const MAKERS = { fake: createFake };

/** The provider for a summary method's connection, or null for an unknown kind. */
export function makeProvider(connection) {
  const make = MAKERS[connection?.kind];
  return make ? make(connection) : null;
}
