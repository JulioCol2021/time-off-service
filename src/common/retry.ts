import { ConflictError } from './domain-errors';

/**
 * Retries a transactional unit of work when the underlying store signals a
 * concurrency conflict (optimistic-lock mismatch or SQLITE_BUSY). After the
 * retries are exhausted the conflict is surfaced as a domain {@link ConflictError}.
 */
export async function withConcurrencyRetry<T>(
  work: () => Promise<T>,
  attempts = 3,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await work();
    } catch (err) {
      if (!isConcurrencyError(err)) throw err;
      lastError = err;
    }
  }
  throw new ConflictError('Concurrent update conflict; please retry', {
    cause: (lastError as Error)?.message,
  });
}

function isConcurrencyError(err: unknown): boolean {
  const name = (err as Error)?.name ?? '';
  const message = (err as Error)?.message ?? '';
  return (
    name === 'OptimisticLockVersionMismatchError' ||
    /SQLITE_BUSY/i.test(message) ||
    /database is locked/i.test(message)
  );
}
