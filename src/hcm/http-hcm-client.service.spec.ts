import { ConfigService } from '@nestjs/config';
import {
  HcmProtocolError,
  HcmUnavailableError,
  InsufficientBalanceError,
  InvalidDimensionsError,
} from '../common/domain-errors';
import { HttpHcmClient } from './http-hcm-client.service';

function fakeResponse(status: number, body: unknown) {
  const text =
    body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return { status, text: async () => text } as unknown as Response;
}

const config = {
  get: (key: string, def: unknown) =>
    (
      ({
        'hcm.baseUrl': 'http://hcm.test',
        'hcm.timeoutMs': 1000,
        'hcm.maxRetries': 2,
      }) as Record<string, unknown>
    )[key] ?? def,
} as unknown as ConfigService;

describe('HttpHcmClient', () => {
  let client: HttpHcmClient;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    client = new HttpHcmClient(config);
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getBalance', () => {
    it('parses a well-formed balance', async () => {
      fetchMock.mockResolvedValueOnce(
        fakeResponse(200, {
          employeeId: 'e',
          locationId: 'l',
          balanceDays: 9,
          asOf: '2026-01-01T00:00:00Z',
        }),
      );
      const balance = await client.getBalance('e', 'l');
      expect(balance.balanceDays).toBe(9);
    });

    it('maps 404 to InvalidDimensionsError', async () => {
      fetchMock.mockResolvedValueOnce(fakeResponse(404, { code: 'INVALID_DIMENSIONS' }));
      await expect(client.getBalance('e', 'l')).rejects.toBeInstanceOf(
        InvalidDimensionsError,
      );
    });

    it('raises a protocol error on a malformed payload', async () => {
      fetchMock.mockResolvedValueOnce(fakeResponse(200, { employeeId: 'e' }));
      await expect(client.getBalance('e', 'l')).rejects.toBeInstanceOf(
        HcmProtocolError,
      );
    });

    it('raises a protocol error on a non-JSON body', async () => {
      fetchMock.mockResolvedValueOnce(fakeResponse(200, '<html>oops</html>'));
      await expect(client.getBalance('e', 'l')).rejects.toBeInstanceOf(
        HcmProtocolError,
      );
    });

    it('retries on 5xx then succeeds', async () => {
      fetchMock
        .mockResolvedValueOnce(fakeResponse(500, { error: 'boom' }))
        .mockResolvedValueOnce(
          fakeResponse(200, { employeeId: 'e', locationId: 'l', balanceDays: 3 }),
        );
      const balance = await client.getBalance('e', 'l');
      expect(balance.balanceDays).toBe(3);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('maps network failures to HcmUnavailableError after retries', async () => {
      fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
      await expect(client.getBalance('e', 'l')).rejects.toBeInstanceOf(
        HcmUnavailableError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(3); // initial + 2 retries
    });
  });

  describe('deduct', () => {
    it('returns the mutation result on success', async () => {
      fetchMock.mockResolvedValueOnce(
        fakeResponse(200, {
          employeeId: 'e',
          locationId: 'l',
          balanceDays: 5,
          accepted: true,
        }),
      );
      const result = await client.deduct('e', 'l', 5, 'key');
      expect(result.balanceDays).toBe(5);
      expect(result.accepted).toBe(true);
    });

    it('maps 422 to InsufficientBalanceError', async () => {
      fetchMock.mockResolvedValueOnce(
        fakeResponse(422, { code: 'INSUFFICIENT_BALANCE' }),
      );
      await expect(client.deduct('e', 'l', 5, 'key')).rejects.toBeInstanceOf(
        InsufficientBalanceError,
      );
    });

    it('does not retry mutations on network failure', async () => {
      fetchMock.mockRejectedValue(new Error('ECONNRESET'));
      await expect(client.deduct('e', 'l', 5, 'key')).rejects.toBeInstanceOf(
        HcmUnavailableError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('getBatch', () => {
    it('parses an array corpus', async () => {
      fetchMock.mockResolvedValueOnce(
        fakeResponse(200, [
          { employeeId: 'e', locationId: 'l', balanceDays: 1 },
          { employeeId: 'e2', locationId: 'l2', balanceDays: 2 },
        ]),
      );
      const batch = await client.getBatch();
      expect(batch).toHaveLength(2);
    });

    it('raises a protocol error when the corpus is not an array', async () => {
      fetchMock.mockResolvedValueOnce(fakeResponse(200, { not: 'an array' }));
      await expect(client.getBatch()).rejects.toBeInstanceOf(HcmProtocolError);
    });
  });
});
