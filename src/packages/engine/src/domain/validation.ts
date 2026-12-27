/** Individual schema violation discovered during validation. */
export interface ValidationIssue {
  path: Array<string | number>;
  message: string;
}

/** Aggregate error type emitted by validators throughout the engine. */
export interface ValidationError {
  issues: ValidationIssue[];
}

const formatPath = (path: Array<string | number>) => {
  if (path.length === 0) return '(root)';
  let formatted = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      formatted += `[${segment}]`;
    } else {
      formatted += formatted ? `.${segment}` : segment;
    }
  }
  return formatted;
};

/** Convert structured validation issues into human-readable strings. */
export const formatValidationErrors = (error: ValidationError): string[] =>
  error.issues.map((issue) => `${formatPath(issue.path)}: ${issue.message}`);

/** Create a validation error instance from raw issues. */
export const createValidationError = (issues: ValidationIssue[]): ValidationError => ({ issues });
