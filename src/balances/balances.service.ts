import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, Repository } from 'typeorm';
import { NotFoundError } from '../common/domain-errors';
import { Balance } from './balance.entity';
import {
  ReconciliationEvent,
  ReconciliationType,
} from './reconciliation-event.entity';

export interface AppliedTruth {
  balance: Balance;
  events: ReconciliationEvent[];
}

/**
 * Owns the local balance projection and the reconciliation audit trail.
 *
 * All mutating helpers accept an optional {@link EntityManager} so callers can
 * compose them inside a single transaction (e.g. "check + hold + create
 * request" must be atomic).
 */
@Injectable()
export class BalancesService {
  private readonly logger = new Logger(BalancesService.name);

  constructor(
    @InjectRepository(Balance)
    private readonly balances: Repository<Balance>,
    @InjectRepository(ReconciliationEvent)
    private readonly events: Repository<ReconciliationEvent>,
  ) {}

  private balanceRepo(manager?: EntityManager): Repository<Balance> {
    return manager ? manager.getRepository(Balance) : this.balances;
  }

  private eventRepo(manager?: EntityManager): Repository<ReconciliationEvent> {
    return manager ? manager.getRepository(ReconciliationEvent) : this.events;
  }

  async findBalance(
    employeeId: string,
    locationId: string,
    manager?: EntityManager,
  ): Promise<Balance | null> {
    return this.balanceRepo(manager).findOne({
      where: { employeeId, locationId },
    });
  }

  async getBalanceOrThrow(
    employeeId: string,
    locationId: string,
  ): Promise<Balance> {
    const balance = await this.findBalance(employeeId, locationId);
    if (!balance) {
      throw new NotFoundError('No balance for employee/location', {
        employeeId,
        locationId,
      });
    }
    return balance;
  }

  async getOrCreate(
    employeeId: string,
    locationId: string,
    manager?: EntityManager,
  ): Promise<Balance> {
    const repo = this.balanceRepo(manager);
    const existing = await repo.findOne({ where: { employeeId, locationId } });
    if (existing) return existing;
    const created = repo.create({
      employeeId,
      locationId,
      hcmBalanceDays: 0,
      pendingHoldDays: 0,
      hcmLastSyncedAt: null,
    });
    return repo.save(created);
  }

  /**
   * Overwrites the cached HCM balance with an authoritative value and detects
   * any discrepancy versus our previous projection. This is the single choke
   * point through which all HCM truth (realtime refresh or batch sync) flows.
   */
  async applyHcmTruth(
    employeeId: string,
    locationId: string,
    hcmBalanceDays: number,
    asOf: Date,
    manager?: EntityManager,
  ): Promise<AppliedTruth> {
    const balance = await this.getOrCreate(employeeId, locationId, manager);
    return this.applyHcmTruthTo(balance, hcmBalanceDays, asOf, manager);
  }

  /**
   * Same as {@link applyHcmTruth} but operates on an already-loaded balance
   * instance. Callers inside a transaction must load the balance once and pass
   * that single instance to every mutating helper, otherwise concurrent saves
   * of distinct instances of the same row would trip optimistic locking.
   */
  async applyHcmTruthTo(
    balance: Balance,
    hcmBalanceDays: number,
    asOf: Date,
    manager?: EntityManager,
  ): Promise<AppliedTruth> {
    const repo = this.balanceRepo(manager);
    const previous = balance.hcmBalanceDays;
    const isFirstSync = balance.hcmLastSyncedAt === null;

    const events: ReconciliationEvent[] = [];
    const record = (type: ReconciliationType, detail: string) =>
      events.push(
        this.buildEvent(type, balance, previous, hcmBalanceDays, detail),
      );

    if (hcmBalanceDays < 0) {
      record(
        'NEGATIVE_BALANCE',
        `HCM reported a negative balance (${hcmBalanceDays}); HCM did not enforce non-negativity`,
      );
    }

    if (!isFirstSync && hcmBalanceDays > previous) {
      record(
        'CREDIT_DETECTED',
        `HCM balance increased independently from ${previous} to ${hcmBalanceDays} (e.g. anniversary/yearly refresh)`,
      );
    } else if (!isFirstSync && hcmBalanceDays < previous) {
      record(
        'DRIFT_DETECTED',
        `HCM balance decreased independently from ${previous} to ${hcmBalanceDays}`,
      );
    }

    if (balance.pendingHoldDays > hcmBalanceDays) {
      record(
        'OVER_COMMITTED',
        `Outstanding holds (${balance.pendingHoldDays}) now exceed HCM balance (${hcmBalanceDays})`,
      );
    }

    balance.hcmBalanceDays = hcmBalanceDays;
    balance.hcmLastSyncedAt = asOf;
    const savedBalance = await repo.save(balance);

    const savedEvents = events.length
      ? await this.eventRepo(manager).save(events)
      : [];
    if (savedEvents.length) {
      this.logger.warn(
        `Reconciliation: ${savedEvents
          .map((e) => e.type)
          .join(', ')} for ${balance.employeeId}/${balance.locationId}`,
      );
    }
    return { balance: savedBalance, events: savedEvents };
  }

  /** Reserves `days` against the available balance (within a transaction). */
  async addHold(
    balance: Balance,
    days: number,
    manager: EntityManager,
  ): Promise<Balance> {
    balance.pendingHoldDays += days;
    return manager.getRepository(Balance).save(balance);
  }

  /** Releases a previously placed hold (rejection / cancellation of a pending request). */
  async releaseHold(
    balance: Balance,
    days: number,
    manager: EntityManager,
  ): Promise<Balance> {
    balance.pendingHoldDays = Math.max(0, balance.pendingHoldDays - days);
    return manager.getRepository(Balance).save(balance);
  }

  /**
   * Settles an approved request: HCM has now applied the deduction, so we trust
   * the post-deduction balance HCM returned and release the local hold.
   */
  async settleApproved(
    balance: Balance,
    days: number,
    hcmBalanceDaysAfter: number,
    manager: EntityManager,
  ): Promise<Balance> {
    balance.hcmBalanceDays = hcmBalanceDaysAfter;
    balance.hcmLastSyncedAt = new Date();
    balance.pendingHoldDays = Math.max(0, balance.pendingHoldDays - days);
    return manager.getRepository(Balance).save(balance);
  }

  /** Reflects a committed credit (e.g. cancelling an already-approved request). */
  async settleCredit(
    balance: Balance,
    hcmBalanceDaysAfter: number,
    manager: EntityManager,
  ): Promise<Balance> {
    balance.hcmBalanceDays = hcmBalanceDaysAfter;
    balance.hcmLastSyncedAt = new Date();
    return manager.getRepository(Balance).save(balance);
  }

  async recordEvent(
    type: ReconciliationType,
    balance: Balance,
    detail: string,
    newHcmBalanceDays: number,
    manager?: EntityManager,
  ): Promise<ReconciliationEvent> {
    const event = this.buildEvent(
      type,
      balance,
      balance.hcmBalanceDays,
      newHcmBalanceDays,
      detail,
    );
    return this.eventRepo(manager).save(event);
  }

  async listReconciliationEvents(filter: {
    employeeId?: string;
    locationId?: string;
  }): Promise<ReconciliationEvent[]> {
    const where: FindOptionsWhere<ReconciliationEvent> = {};
    if (filter.employeeId) where.employeeId = filter.employeeId;
    if (filter.locationId) where.locationId = filter.locationId;
    return this.events.find({
      where,
      order: { detectedAt: 'DESC' },
    });
  }

  private buildEvent(
    type: ReconciliationType,
    balance: Balance,
    previousHcm: number,
    newHcm: number,
    detail: string,
  ): ReconciliationEvent {
    return this.events.create({
      type,
      employeeId: balance.employeeId,
      locationId: balance.locationId,
      previousHcmBalanceDays: previousHcm,
      newHcmBalanceDays: newHcm,
      pendingHoldDays: balance.pendingHoldDays,
      detail,
    });
  }
}
