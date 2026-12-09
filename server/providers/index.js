// Providers: where a summary is written. Each one has
//   kind, usesLocalMemory (whether the memory check applies by default),
//   check()             throws a ProviderError when it can't be called right now
//   countTokens(text)   a token count, or null when the provider can't count (an estimate is used)
//   call({ system, user, schema, skill, maxTokens, timeoutMs, signal }) -> { json, raw, model, usage: { input, output } }
//                       skill: { name, from, dir } of the skill writing a summary, else null; an agent calls it
//                       by name (/name) where it can, and keeps a record of every call
// Errors are sorted the way the processor treats them:
//   infra      the server or the CLI is not there (not counted as a try; the processor waits)
//   transient  a timeout, a server error, an answer in the wrong shape (counted, tried again later)
//   permanent  will not work however often it is tried
import { createFake } from './fake.js';
import { createHermes } from './hermes.js';
import { createOpencode } from './opencode.js';
import { createClaude } from './claude.js';

export { ProviderError } from './error.js';

// Connections of the old 'local' kind (a model server called directly) have no provider: local models
// are reached through Hermes Agent or OpenCode now, and the settings page asks for those connections to be switched.
const MAKERS = { fake: createFake, hermes: createHermes, opencode: createOpencode, claude: createClaude };

/** The provider for a summary method (its connection, model and effort), or null for an unknown kind. */
export function makeProvider(method) {
  const make = MAKERS[method?.connection?.kind];
  return make ? make(method.connection, method) : null;
}
