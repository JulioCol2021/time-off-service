import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HcmProtocolError,
  HcmUnavailableError,
  InsufficientBalanceError,
  InvalidDimensionsError,
} from '../common/domain-errors';
import { HcmBalance, HcmClient, HcmMutationResult } from './hcm.types';

interface HcmCallResult {
  status: number;
  body: unknown;
}

/**
 * HTTP client for the HCM Source of Truth.
 *
 * Defensive posture (per the brief, HCM error reporting "may not always be
 * guaranteed"):
 *  - GET calls are retried on transient/5xx/network failures (idempotent).
 *  - Mutations are NOT retried on ambiguous failures to avoid double-applying;
 *    they carry an idempotency key so the *caller* (or a defensive HCM) can
 *    safely dedupe.
 *  - Every response shape is validated; malformed payloads raise a protocol
 *    error rather than silently corrupting local balances.
 */
@Injectable()
export class HttpHcmClient implements HcmClient {
  private readonly logger = new Logger(HttpHcmClient.name);
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(config: ConfigService) {
    this.baseUrl = config.get<string>('hcm.baseUrl', 'http://localhost:4000');
    this.timeoutMs = config.get<number>('hcm.timeoutMs', 3000);
    this.maxRetries = config.get<number>('hcm.maxRetries', 2);
  }

  async getBalance(employeeId: string, locationId: string): Promise<HcmBalance> {
    const path = `/hcm/v1/employees/${enc(employeeId)}/locations/${enc(locationId)}/balance`;
    const { status, body } = await this.requestWithRetry('GET', path);

    if (status === 404) {
      throw new InvalidDimensionsError(
        `HCM does not recognise employee/location combination`,
        { employeeId, locationId },
      );
    }
    this.assertOk(status, body, 'getBalance');
    return this.parseBalance(body);
  }

  async deduct(
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): Promise<HcmMutationResult> {
    return this.mutate('deduct', employeeId, locationId, days, idempotencyKey);
  }

  async credit(
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): Promise<HcmMutationResult> {
    return this.mutate('credit', employeeId, locationId, days, idempotencyKey);
  }

  async getBatch(): Promise<HcmBalance[]> {
    const { status, body } = await this.requestWithRetry('GET', '/hcm/v1/balances');
    this.assertOk(status, body, 'getBatch');
    if (!Array.isArray(body)) {
      throw new HcmProtocolError('HCM batch response was not an array');
    }
    return body.map((item) => this.parseBalance(item));
  }

  private async mutate(
    op: 'deduct' | 'credit',
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): Promise<HcmMutationResult> {
    const path = `/hcm/v1/employees/${enc(employeeId)}/locations/${enc(locationId)}/${op}`;
    // Mutations are sent once (no blind retry) to avoid double application.
    const { status, body } = await this.request('POST', path, {
      days,
      idempotencyKey,
    });

    if (status === 404) {
      throw new InvalidDimensionsError(
        `HCM does not recognise employee/location combination`,
        { employeeId, locationId },
      );
    }
    if (status === 409 || status === 422) {
      throw new InsufficientBalanceError(
        `HCM rejected ${op}: insufficient balance`,
        { employeeId, locationId, days, hcm: body },
      );
    }
    this.assertOk(status, body, op);
    return this.parseMutation(body);
  }

  // --- transport helpers ---------------------------------------------------

  private async requestWithRetry(
    method: 'GET' | 'POST',
    path: string,
    payload?: unknown,
  ): Promise<HcmCallResult> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const result = await this.request(method, path, payload);
        // Retry only on 5xx (transient server faults).
        if (result.status >= 500 && attempt < this.maxRetries) {
          continue;
        }
        return result;
      } catch (err) {
        // A malformed response is a protocol problem, not transient — do not
        // retry it or mask it as unavailability.
        if (err instanceof HcmProtocolError) throw err;
        lastError = err;
        if (attempt >= this.maxRetries) break;
      }
    }
    throw new HcmUnavailableError('HCM is unreachable', {
      path,
      cause: (lastError as Error)?.message,
    });
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    payload?: unknown,
  ): Promise<HcmCallResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let status: number;
    let text: string;
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: controller.signal,
      });
      status = response.status;
      text = await response.text();
    } catch (err) {
      // Network errors / timeouts surface as unavailability to the caller.
      throw new HcmUnavailableError('HCM request failed', {
        path,
        cause: (err as Error)?.message,
      });
    } finally {
      clearTimeout(timer);
    }
    // Parsing happens outside the network try/catch so a bad body raises a
    // protocol error rather than being mislabelled as a transport failure.
    const body = text.length ? safeJsonParse(text) : null;
    return { status, body };
  }

  private assertOk(status: number, body: unknown, op: string): void {
    if (status < 200 || status >= 300) {
      throw new HcmUnavailableError(`HCM ${op} returned status ${status}`, {
        status,
        body,
      });
    }
  }

  private parseBalance(body: unknown): HcmBalance {
    const b = body as Partial<HcmBalance>;
    if (
      !b ||
      typeof b.employeeId !== 'string' ||
      typeof b.locationId !== 'string' ||
      typeof b.balanceDays !== 'number' ||
      Number.isNaN(b.balanceDays)
    ) {
      throw new HcmProtocolError('HCM balance payload is malformed', {
        body,
      });
    }
    return {
      employeeId: b.employeeId,
      locationId: b.locationId,
      balanceDays: b.balanceDays,
      asOf: typeof b.asOf === 'string' ? b.asOf : new Date().toISOString(),
    };
  }

  private parseMutation(body: unknown): HcmMutationResult {
    const balance = this.parseBalance(body);
    const accepted = (body as { accepted?: unknown }).accepted;
    return {
      ...balance,
      accepted: typeof accepted === 'boolean' ? accepted : undefined,
    };
  }
}

function enc(value: string): string {
  return encodeURIComponent(value);
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new HcmProtocolError('HCM returned a non-JSON body', { text });
  }
}
