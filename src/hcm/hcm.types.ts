/** Wire contract exposed by the HCM (Source of Truth) system. */

export interface HcmBalance {
  employeeId: string;
  locationId: string;
  /** Available balance, in whole days, as currently held by HCM. */
  balanceDays: number;
  /** ISO-8601 timestamp describing when HCM computed this value. */
  asOf: string;
}

export interface HcmMutationResult {
  employeeId: string;
  locationId: string;
  /** Resulting balance after the mutation, as reported by HCM. */
  balanceDays: number;
  asOf: string;
  /**
   * Whether HCM explicitly acknowledged the mutation as accepted.
   * A defensive HCM may omit this; the client treats `undefined` as "unknown".
   */
  accepted?: boolean;
}

/** Abstraction over the HCM client so services can be unit-tested with a fake. */
export interface HcmClient {
  getBalance(employeeId: string, locationId: string): Promise<HcmBalance>;
  deduct(
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): Promise<HcmMutationResult>;
  credit(
    employeeId: string,
    locationId: string,
    days: number,
    idempotencyKey: string,
  ): Promise<HcmMutationResult>;
  getBatch(): Promise<HcmBalance[]>;
}

export const HCM_CLIENT = Symbol('HCM_CLIENT');
