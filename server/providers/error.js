/** A provider failure, sorted by what the processor should do about it (see providers/index.js). */
export class ProviderError extends Error {
  constructor(kind, code, message = code) {
    super(message);
    this.kind = kind; // 'infra' | 'transient' | 'permanent'
    this.code = code;
  }
}
