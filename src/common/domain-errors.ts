/**
 * Domain-level error taxonomy. These are transport-agnostic; an exception
 * filter maps them to HTTP responses. Keeping them separate from HTTP keeps
 * the services testable in isolation.
 */
export type DomainErrorCode =
  | 'INSUFFICIENT_BALANCE'
  | 'INVALID_DIMENSIONS'
  | 'INVALID_REQUEST'
  | 'INVALID_STATE_TRANSITION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'HCM_UNAVAILABLE'
  | 'HCM_PROTOCOL_ERROR';

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InsufficientBalanceError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INSUFFICIENT_BALANCE', message, details);
  }
}

export class InvalidDimensionsError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INVALID_DIMENSIONS', message, details);
  }
}

export class InvalidRequestError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INVALID_REQUEST', message, details);
  }
}

export class InvalidStateTransitionError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INVALID_STATE_TRANSITION', message, details);
  }
}

export class NotFoundError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('NOT_FOUND', message, details);
  }
}

export class ConflictError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('CONFLICT', message, details);
  }
}

export class HcmUnavailableError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('HCM_UNAVAILABLE', message, details);
  }
}

export class HcmProtocolError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('HCM_PROTOCOL_ERROR', message, details);
  }
}
