import { Balance } from './balance.entity';

export interface BalanceView {
  employeeId: string;
  locationId: string;
  availableDays: number;
  hcmBalanceDays: number;
  pendingHoldDays: number;
  hcmLastSyncedAt: string | null;
  version: number;
}

export function toBalanceView(balance: Balance): BalanceView {
  return {
    employeeId: balance.employeeId,
    locationId: balance.locationId,
    availableDays: balance.availableDays,
    hcmBalanceDays: balance.hcmBalanceDays,
    pendingHoldDays: balance.pendingHoldDays,
    hcmLastSyncedAt: balance.hcmLastSyncedAt
      ? balance.hcmLastSyncedAt.toISOString()
      : null,
    version: balance.version,
  };
}
