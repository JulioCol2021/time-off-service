import { ConflictError } from './domain-errors';
import { withConcurrencyRetry } from './retry';

describe('withConcurrencyRetry', () => {
  it('returns the result when the work succeeds', async () => {
    await expect(withConcurrencyRetry(async () => 42)).resolves.toBe(42);
  });

  it('retries on a concurrency error and eventually succeeds', async () => {
    let calls = 0;
    const result = await withConcurrencyRetry(async () => {
      calls += 1;
      if (calls < 2) {
        const err = new Error('OptimisticLockVersionMismatchError');
        err.name = 'OptimisticLockVersionMismatchError';
        throw err;
      }
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(calls).toBe(2);
  });

  it('maps an exhausted concurrency conflict to ConflictError', async () => {
    await expect(
      withConcurrencyRetry(async () => {
        throw new Error('database is locked (SQLITE_BUSY)');
      }, 2),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('does not retry non-concurrency errors', async () => {
    let calls = 0;
    await expect(
      withConcurrencyRetry(async () => {
        calls += 1;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(calls).toBe(1);
  });
});
