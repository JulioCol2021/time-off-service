import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { BalancesService } from '../balances/balances.service';
import { inclusiveDayCount } from '../common/dates';
import {
  ConflictError,
  InsufficientBalanceError,
  InvalidStateTransitionError,
  NotFoundError,
} from '../common/domain-errors';
import { withConcurrencyRetry } from '../common/retry';
import { HCM_CLIENT, HcmClient } from '../hcm/hcm.types';
import { CreateTimeOffRequestDto } from './dto/create-time-off-request.dto';
import { TimeOffRequest, TimeOffStatus } from './time-off-request.entity';

export interface ListFilter {
  employeeId?: string;
  locationId?: string;
  status?: TimeOffStatus;
}

/**
 * Orchestrates the full lifecycle of a time-off request while keeping the local
 * balance projection and HCM (Source of Truth) consistent.
 *
 * Invariants:
 *  - A PENDING request always holds `days` against the local balance.
 *  - HCM is only mutated on approval (deduct) and on cancellation of an already
 *    approved request (credit). Both carry idempotency keys.
 *  - HCM is treated defensively: we re-read/trust its returned balance and log a
 *    reconciliation event whenever it behaves unexpectedly (e.g. fails to reject
 *    an over-deduction).
 */
@Injectable()
export class TimeOffService {
  private readonly logger = new Logger(TimeOffService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(TimeOffRequest)
    private readonly requests: Repository<TimeOffRequest>,
    private readonly balances: BalancesService,
    @Inject(HCM_CLIENT) private readonly hcm: HcmClient,
  ) {}

  async create(
    dto: CreateTimeOffRequestDto,
    idempotencyKey?: string,
  ): Promise<TimeOffRequest> {
    const days = inclusiveDayCount(dto.startDate, dto.endDate);

    if (idempotencyKey) {
      const existing = await this.requests.findOne({ where: { idempotencyKey } });
      if (existing) return existing;
    }

    // Validate dimensions + pull current truth from HCM *before* opening the
    // transaction (no network I/O while holding a write lock).
    const truth = await this.hcm.getBalance(dto.employeeId, dto.locationId);

    // Phase 1: persist the refreshed HCM truth in its own transaction. This
    // keeps the local cache accurate (and surfaces anniversary credits) even if
    // the request is ultimately rejected for insufficient balance below.
    await withConcurrencyRetry(() =>
      this.dataSource.transaction(async (manager) => {
        const balance = await this.balances.getOrCreate(
          dto.employeeId,
          dto.locationId,
          manager,
        );
        await this.balances.applyHcmTruthTo(
          balance,
          truth.balanceDays,
          new Date(truth.asOf),
          manager,
        );
      }),
    );

    // Phase 2: atomically check availability, place the hold and persist the
    // request. Anything that fails here rolls back without leaking a hold.
    return withConcurrencyRetry(() =>
      this.dataSource.transaction(async (manager) => {
        if (idempotencyKey) {
          const existing = await manager
            .getRepository(TimeOffRequest)
            .findOne({ where: { idempotencyKey } });
          if (existing) return existing;
        }

        const balance = await this.balances.getOrCreate(
          dto.employeeId,
          dto.locationId,
          manager,
        );

        if (balance.availableDays < days) {
          throw new InsufficientBalanceError(
            'Not enough available balance for this request',
            {
              requested: days,
              available: balance.availableDays,
              employeeId: dto.employeeId,
              locationId: dto.locationId,
            },
          );
        }

        await this.balances.addHold(balance, days, manager);

        const request = manager.getRepository(TimeOffRequest).create({
          employeeId: dto.employeeId,
          locationId: dto.locationId,
          startDate: dto.startDate.slice(0, 10),
          endDate: dto.endDate.slice(0, 10),
          days,
          status: TimeOffStatus.PENDING,
          committedToHcm: false,
          idempotencyKey: idempotencyKey ?? null,
          reason: dto.reason ?? null,
        });
        return manager.getRepository(TimeOffRequest).save(request);
      }),
    );
  }

  async findOne(id: string): Promise<TimeOffRequest> {
    const request = await this.requests.findOne({ where: { id } });
    if (!request) {
      throw new NotFoundError('Time-off request not found', { id });
    }
    return request;
  }

  async list(filter: ListFilter): Promise<TimeOffRequest[]> {
    const where: ListFilter = {};
    if (filter.employeeId) where.employeeId = filter.employeeId;
    if (filter.locationId) where.locationId = filter.locationId;
    if (filter.status) where.status = filter.status;
    return this.requests.find({ where, order: { createdAt: 'DESC' } });
  }

  /** Manager approves: commit the deduction to HCM, then settle locally. */
  async approve(id: string, note?: string): Promise<TimeOffRequest> {
    const request = await this.findOne(id);
    this.assertStatus(request, TimeOffStatus.PENDING);

    let result;
    try {
      result = await this.hcm.deduct(
        request.employeeId,
        request.locationId,
        request.days,
        request.id,
      );
    } catch (err) {
      if (err instanceof InsufficientBalanceError) {
        // HCM disagreed with our cached availability: correct our projection,
        // release the hold and reject the request defensively.
        await this.handleHcmRejection(request, note);
        throw err;
      }
      throw err; // HcmUnavailable / protocol errors bubble up; request stays PENDING.
    }

    const driftToNegative = result.balanceDays < 0;

    return withConcurrencyRetry(() =>
      this.dataSource.transaction(async (manager) => {
        const fresh = await this.reloadForTransition(manager, id, TimeOffStatus.PENDING);
        const balance = await this.balances.getOrCreate(
          request.employeeId,
          request.locationId,
          manager,
        );

        await this.balances.settleApproved(
          balance,
          fresh.days,
          result.balanceDays,
          manager,
        );

        if (driftToNegative) {
          await this.balances.recordEvent(
            'NEGATIVE_BALANCE',
            balance,
            `HCM accepted a deduction that left the balance negative (${result.balanceDays}); HCM did not enforce sufficiency`,
            result.balanceDays,
            manager,
          );
        }

        fresh.status = TimeOffStatus.APPROVED;
        fresh.committedToHcm = true;
        fresh.hcmReference = result.asOf;
        fresh.decisionNote = note ?? null;
        return manager.getRepository(TimeOffRequest).save(fresh);
      }),
    );
  }

  /** Manager rejects a pending request: release the hold, no HCM mutation. */
  async reject(id: string, note?: string): Promise<TimeOffRequest> {
    const request = await this.findOne(id);
    this.assertStatus(request, TimeOffStatus.PENDING);

    return withConcurrencyRetry(() =>
      this.dataSource.transaction(async (manager) => {
        const fresh = await this.reloadForTransition(manager, id, TimeOffStatus.PENDING);
        const balance = await this.balances.getOrCreate(
          fresh.employeeId,
          fresh.locationId,
          manager,
        );
        await this.balances.releaseHold(balance, fresh.days, manager);
        fresh.status = TimeOffStatus.REJECTED;
        fresh.decisionNote = note ?? null;
        return manager.getRepository(TimeOffRequest).save(fresh);
      }),
    );
  }

  /** Cancel a request. Pending → release hold. Approved → credit back to HCM. */
  async cancel(id: string, note?: string): Promise<TimeOffRequest> {
    const request = await this.findOne(id);

    if (
      request.status === TimeOffStatus.REJECTED ||
      request.status === TimeOffStatus.CANCELLED
    ) {
      throw new InvalidStateTransitionError(
        `Cannot cancel a request in status ${request.status}`,
        { id, status: request.status },
      );
    }

    if (request.status === TimeOffStatus.PENDING) {
      return withConcurrencyRetry(() =>
        this.dataSource.transaction(async (manager) => {
          const fresh = await this.reloadForTransition(manager, id, TimeOffStatus.PENDING);
          const balance = await this.balances.getOrCreate(
            fresh.employeeId,
            fresh.locationId,
            manager,
          );
          await this.balances.releaseHold(balance, fresh.days, manager);
          fresh.status = TimeOffStatus.CANCELLED;
          fresh.decisionNote = note ?? null;
          return manager.getRepository(TimeOffRequest).save(fresh);
        }),
      );
    }

    // APPROVED → reverse the committed deduction in HCM.
    const result = await this.hcm.credit(
      request.employeeId,
      request.locationId,
      request.days,
      `${request.id}:cancel`,
    );

    return withConcurrencyRetry(() =>
      this.dataSource.transaction(async (manager) => {
        const fresh = await this.reloadForTransition(manager, id, TimeOffStatus.APPROVED);
        const balance = await this.balances.getOrCreate(
          fresh.employeeId,
          fresh.locationId,
          manager,
        );
        await this.balances.settleCredit(balance, result.balanceDays, manager);
        fresh.status = TimeOffStatus.CANCELLED;
        fresh.decisionNote = note ?? null;
        return manager.getRepository(TimeOffRequest).save(fresh);
      }),
    );
  }

  // --- internals -----------------------------------------------------------

  private async handleHcmRejection(
    request: TimeOffRequest,
    note?: string,
  ): Promise<void> {
    // Re-pull HCM truth so our cache reflects reality, then release + reject.
    let truthDays: number | null = null;
    try {
      const truth = await this.hcm.getBalance(
        request.employeeId,
        request.locationId,
      );
      truthDays = truth.balanceDays;
    } catch {
      // If HCM is now unreachable we still release the hold below.
    }

    await withConcurrencyRetry(() =>
      this.dataSource.transaction(async (manager) => {
        const fresh = await this.reloadForTransition(
          manager,
          request.id,
          TimeOffStatus.PENDING,
        );
        const balance = await this.balances.getOrCreate(
          fresh.employeeId,
          fresh.locationId,
          manager,
        );
        if (truthDays !== null) {
          // Mutate the *same* balance instance we will release the hold on, so
          // both writes go through one optimistic-version lineage.
          await this.balances.applyHcmTruthTo(
            balance,
            truthDays,
            new Date(),
            manager,
          );
        }
        await this.balances.releaseHold(balance, fresh.days, manager);
        fresh.status = TimeOffStatus.REJECTED;
        fresh.decisionNote =
          note ?? 'Auto-rejected: HCM reported insufficient balance';
        await manager.getRepository(TimeOffRequest).save(fresh);
      }),
    );
  }

  private assertStatus(
    request: TimeOffRequest,
    expected: TimeOffStatus,
  ): void {
    if (request.status !== expected) {
      throw new InvalidStateTransitionError(
        `Request must be ${expected} but is ${request.status}`,
        { id: request.id, status: request.status },
      );
    }
  }

  private async reloadForTransition(
    manager: { getRepository: typeof DataSource.prototype.getRepository },
    id: string,
    expected: TimeOffStatus,
  ): Promise<TimeOffRequest> {
    const fresh = await manager
      .getRepository(TimeOffRequest)
      .findOne({ where: { id } });
    if (!fresh) {
      throw new NotFoundError('Time-off request not found', { id });
    }
    if (fresh.status !== expected) {
      throw new ConflictError(
        `Request changed concurrently; expected ${expected} but is ${fresh.status}`,
        { id, status: fresh.status },
      );
    }
    return fresh;
  }
}
