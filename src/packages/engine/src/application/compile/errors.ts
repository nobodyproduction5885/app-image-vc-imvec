/** Raised when manifest compilation fails due to structural issues. */
export class ManifestCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestCompileError';
  }
}
