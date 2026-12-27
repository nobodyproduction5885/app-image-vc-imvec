import type { ValidationError } from '../../domain/validation.js';

export interface ValidationFailure {
  success: false;
  error: ValidationError;
}

export interface ValidationSuccess<T> {
  success: true;
  data: T;
}

export type ValidationResult<T> = ValidationFailure | ValidationSuccess<T>;
