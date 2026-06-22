import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { DomainError, DomainErrorCode } from './domain-errors';

const STATUS_BY_CODE: Record<DomainErrorCode, HttpStatus> = {
  INSUFFICIENT_BALANCE: HttpStatus.UNPROCESSABLE_ENTITY,
  INVALID_DIMENSIONS: HttpStatus.UNPROCESSABLE_ENTITY,
  INVALID_REQUEST: HttpStatus.BAD_REQUEST,
  INVALID_STATE_TRANSITION: HttpStatus.CONFLICT,
  NOT_FOUND: HttpStatus.NOT_FOUND,
  CONFLICT: HttpStatus.CONFLICT,
  HCM_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  HCM_PROTOCOL_ERROR: HttpStatus.BAD_GATEWAY,
};

/**
 * Translates the domain error taxonomy (and unexpected errors) into a
 * consistent JSON error envelope so callers get stable, machine-readable codes.
 */
@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(DomainExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof DomainError) {
      const status = STATUS_BY_CODE[exception.code];
      res.status(status).json({
        error: {
          code: exception.code,
          message: exception.message,
          details: exception.details ?? null,
        },
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      res.status(status).json({
        error: {
          code: status === HttpStatus.BAD_REQUEST ? 'INVALID_REQUEST' : 'HTTP_ERROR',
          message:
            typeof payload === 'string'
              ? payload
              : ((payload as Record<string, unknown>).message ?? exception.message),
          details: typeof payload === 'object' ? payload : null,
        },
      });
      return;
    }

    this.logger.error('Unhandled exception', exception as Error);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
        details: null,
      },
    });
  }
}
