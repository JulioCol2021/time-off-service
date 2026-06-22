import {
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

export interface MockBalanceRecord {
  employeeId: string;
  locationId: string;
  balanceDays: number;
  asOf: string;
}

export interface MutationResult {
  employeeId: string;
  locationId: string;
  balanceDays: number;
  asOf: string;
  accepted: boolean;
}

export interface ResetOptions {
  balances?: Array<{
    employeeId: string;
    locationId: string;
    balanceDays: number;
  }>;
  /** When false, the mock does NOT reject over-deductions (defensive test mode). */
  enforceBalance?: boolean;
  /** When true, every operational call returns 503 (HCM outage simulation). */
  simulateUnavailable?: boolean;
}

/**
 * In-memory, stateful mock of the HCM Source of Truth.
 *
 * It is deliberately configurable so the test suite can exercise the
 * Time-Off service's defensive behaviour:
 *  - `enforceBalance = false` lets deductions drive the balance negative,
 *    proving the service detects the anomaly instead of trusting HCM blindly.
 *  - `simulateUnavailable = true` proves the service degrades gracefully.
 *  - unseeded dimensions return 404 → invalid-combination handling.
 *  - deduct/credit are idempotent by `idempotencyKey`.
 */
@Injectable()
export class HcmMockService {
  private balances = new Map<string, number>();
  private appliedMutations = new Map<string, MutationResult>();
  private enforceBalance = true;
  private simulateUnavailable = false;

  reset(options: ResetOptions = {}): void {
    this.balances.clear();
    this.appliedMutations.clear();
    this.enforceBalance = options.enforceBalance ?? true;
    this.simulateUnavailable = options.simulateUnavailable ?? false;
    for (const b of options.balances ?? []) {
      this.balances.set(this.key(b.employeeId, b.locationId), b.balanceDays);
    }
  }

  setUnavailable(value: boolean): void {
    this.simulateUnavailable = value;
  }

  getBalance(employeeId: string, locationId: string): MockBalanceRecord {
    this.guardAvailable();
    const value = this.balances.get(this.key(employeeId, locationId));
    if (value === undefined) {
      throw new NotFoundException({
        code: 'INVALID_DIMENSIONS',
        message: 'Unknown employee/location combination',
      });
    }
    return this.record(employeeId, locationId, value);
  }

  getBatch(): MockBalanceRecord[] {
    this.guardAvailable();
    const out: MockBalanceRecord[] = [];
    for (const [key, value] of this.balances.entries()) {
      const [employeeId, locationId] = key.split('::');
      out.push(this.record(employeeId, locationId, value));
    }
    return out;
  }

  deduct(
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): MutationResult {
    return this.mutate(employeeId, locationId, -days, idempotencyKey, true);
  }

  credit(
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): MutationResult {
    return this.mutate(employeeId, locationId, days, idempotencyKey, false);
  }

  /** Simulate an independent HCM change (e.g. work-anniversary bonus). */
  adjust(employeeId: string, locationId: string, delta: number): MockBalanceRecord {
    const key = this.key(employeeId, locationId);
    const current = this.balances.get(key) ?? 0;
    const next = current + delta;
    this.balances.set(key, next);
    return this.record(employeeId, locationId, next);
  }

  private mutate(
    employeeId: string,
    locationId: string,
    delta: number,
    idempotencyKey: string,
    isDeduction: boolean,
  ): MutationResult {
    this.guardAvailable();

    if (idempotencyKey && this.appliedMutations.has(idempotencyKey)) {
      return this.appliedMutations.get(idempotencyKey)!;
    }

    const key = this.key(employeeId, locationId);
    const current = this.balances.get(key);
    if (current === undefined) {
      throw new NotFoundException({
        code: 'INVALID_DIMENSIONS',
        message: 'Unknown employee/location combination',
      });
    }

    if (isDeduction && this.enforceBalance && current + delta < 0) {
      throw new HttpException(
        { code: 'INSUFFICIENT_BALANCE', message: 'Not enough balance in HCM' },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const next = current + delta;
    this.balances.set(key, next);
    const result: MutationResult = {
      ...this.record(employeeId, locationId, next),
      accepted: true,
    };
    if (idempotencyKey) {
      this.appliedMutations.set(idempotencyKey, result);
    }
    return result;
  }

  private guardAvailable(): void {
    if (this.simulateUnavailable) {
      throw new ServiceUnavailableException({
        code: 'HCM_UNAVAILABLE',
        message: 'HCM is temporarily unavailable',
      });
    }
  }

  private record(
    employeeId: string,
    locationId: string,
    balanceDays: number,
  ): MockBalanceRecord {
    return {
      employeeId,
      locationId,
      balanceDays,
      asOf: new Date().toISOString(),
    };
  }

  private key(employeeId: string, locationId: string): string {
    return `${employeeId}::${locationId}`;
  }
}
