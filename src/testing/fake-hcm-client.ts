import {
  HcmUnavailableError,
  InsufficientBalanceError,
  InvalidDimensionsError,
} from '../common/domain-errors';
import { HcmBalance, HcmClient, HcmMutationResult } from '../hcm/hcm.types';

/**
 * In-memory {@link HcmClient} for unit tests. Mirrors the contractual behaviour
 * of the real HCM (and the mock server) but throws the domain errors directly,
 * so service-level tests need no HTTP.
 */
export class FakeHcmClient implements HcmClient {
  private balances = new Map<string, number>();
  private applied = new Map<string, HcmMutationResult>();
  enforceBalance = true;
  unavailable = false;

  seed(employeeId: string, locationId: string, balanceDays: number): void {
    this.balances.set(this.key(employeeId, locationId), balanceDays);
  }

  /** Simulate an independent HCM change (anniversary / yearly refresh). */
  adjust(employeeId: string, locationId: string, delta: number): void {
    const key = this.key(employeeId, locationId);
    this.balances.set(key, (this.balances.get(key) ?? 0) + delta);
  }

  peek(employeeId: string, locationId: string): number | undefined {
    return this.balances.get(this.key(employeeId, locationId));
  }

  async getBalance(employeeId: string, locationId: string): Promise<HcmBalance> {
    this.guard();
    const value = this.balances.get(this.key(employeeId, locationId));
    if (value === undefined) {
      throw new InvalidDimensionsError('Unknown combination', {
        employeeId,
        locationId,
      });
    }
    return this.record(employeeId, locationId, value);
  }

  async deduct(
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): Promise<HcmMutationResult> {
    return this.mutate(employeeId, locationId, -days, idempotencyKey, true);
  }

  async credit(
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): Promise<HcmMutationResult> {
    return this.mutate(employeeId, locationId, days, idempotencyKey, false);
  }

  async getBatch(): Promise<HcmBalance[]> {
    this.guard();
    return [...this.balances.entries()].map(([key, value]) => {
      const [employeeId, locationId] = key.split('::');
      return this.record(employeeId, locationId, value);
    });
  }

  private async mutate(
    employeeId: string,
    locationId: string,
    delta: number,
    idempotencyKey: string,
    isDeduction: boolean,
  ): Promise<HcmMutationResult> {
    this.guard();
    if (idempotencyKey && this.applied.has(idempotencyKey)) {
      return this.applied.get(idempotencyKey)!;
    }
    const key = this.key(employeeId, locationId);
    const current = this.balances.get(key);
    if (current === undefined) {
      throw new InvalidDimensionsError('Unknown combination', {
        employeeId,
        locationId,
      });
    }
    if (isDeduction && this.enforceBalance && current + delta < 0) {
      throw new InsufficientBalanceError('HCM rejected: insufficient balance', {
        employeeId,
        locationId,
      });
    }
    const next = current + delta;
    this.balances.set(key, next);
    const result: HcmMutationResult = {
      ...this.record(employeeId, locationId, next),
      accepted: true,
    };
    if (idempotencyKey) this.applied.set(idempotencyKey, result);
    return result;
  }

  private guard(): void {
    if (this.unavailable) {
      throw new HcmUnavailableError('HCM is unreachable');
    }
  }

  private record(
    employeeId: string,
    locationId: string,
    balanceDays: number,
  ): HcmBalance {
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
