import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { Balance } from '../balances/balance.entity';
import { ReconciliationEvent } from '../balances/reconciliation-event.entity';
import { BalancesService } from '../balances/balances.service';
import {
  HcmUnavailableError,
  InsufficientBalanceError,
  InvalidDimensionsError,
  InvalidStateTransitionError,
} from '../common/domain-errors';
import { HCM_CLIENT } from '../hcm/hcm.types';
import { FakeHcmClient } from '../testing/fake-hcm-client';
import { inMemoryTypeOrm } from '../testing/in-memory-db';
import { TimeOffRequest, TimeOffStatus } from './time-off-request.entity';
import { TimeOffService } from './time-off.service';

describe('TimeOffService', () => {
  let moduleRef: TestingModule;
  let service: TimeOffService;
  let balances: BalancesService;
  let dataSource: DataSource;
  let hcm: FakeHcmClient;

  const EMP = 'emp-1';
  const LOC = 'loc-us';

  const createDto = (overrides: Partial<Record<string, string>> = {}) => ({
    employeeId: EMP,
    locationId: LOC,
    startDate: '2026-03-02',
    endDate: '2026-03-06', // 5 inclusive days
    ...overrides,
  });

  beforeEach(async () => {
    hcm = new FakeHcmClient();
    hcm.seed(EMP, LOC, 10);

    moduleRef = await Test.createTestingModule({
      imports: inMemoryTypeOrm([Balance, ReconciliationEvent, TimeOffRequest]),
      providers: [
        BalancesService,
        TimeOffService,
        { provide: HCM_CLIENT, useValue: hcm },
      ],
    }).compile();

    service = moduleRef.get(TimeOffService);
    balances = moduleRef.get(BalancesService);
    dataSource = moduleRef.get(DataSource);
  });

  afterEach(async () => {
    await dataSource.destroy();
    await moduleRef.close();
  });

  const available = async () =>
    (await balances.getBalanceOrThrow(EMP, LOC)).availableDays;

  describe('create', () => {
    it('creates a PENDING request and holds the days', async () => {
      const request = await service.create(createDto());
      expect(request.status).toBe(TimeOffStatus.PENDING);
      expect(request.days).toBe(5);
      expect(await available()).toBe(5); // 10 - 5 hold
    });

    it('rejects when the requested days exceed the available balance', async () => {
      await expect(
        service.create(createDto({ endDate: '2026-03-20' })),
      ).rejects.toBeInstanceOf(InsufficientBalanceError);
      expect(await available()).toBe(10); // unchanged, no hold leaked
    });

    it('rejects an unknown employee/location combination', async () => {
      await expect(
        service.create(createDto({ locationId: 'loc-unknown' })),
      ).rejects.toBeInstanceOf(InvalidDimensionsError);
    });

    it('is idempotent for a repeated idempotency key', async () => {
      const first = await service.create(createDto(), 'key-123');
      const second = await service.create(createDto(), 'key-123');
      expect(second.id).toBe(first.id);
      expect(await available()).toBe(5); // hold placed only once
    });

    it('propagates HCM unavailability', async () => {
      hcm.unavailable = true;
      await expect(service.create(createDto())).rejects.toBeInstanceOf(
        HcmUnavailableError,
      );
    });

    it('picks up an anniversary credit when refreshing at create time', async () => {
      // HCM independently bumps the balance before the request is filed.
      hcm.adjust(EMP, LOC, 5); // 10 -> 15
      const request = await service.create(createDto({ endDate: '2026-03-13' })); // 12 days
      expect(request.status).toBe(TimeOffStatus.PENDING);
      expect(await available()).toBe(3); // 15 - 12
    });
  });

  describe('approve', () => {
    it('commits the deduction to HCM and settles locally', async () => {
      const request = await service.create(createDto());
      const approved = await service.approve(request.id, 'looks good');
      expect(approved.status).toBe(TimeOffStatus.APPROVED);
      expect(approved.committedToHcm).toBe(true);
      expect(hcm.peek(EMP, LOC)).toBe(5); // HCM deducted
      expect(await available()).toBe(5); // hold cleared, mirrors HCM
    });

    it('rejects approving a non-pending request', async () => {
      const request = await service.create(createDto());
      await service.approve(request.id);
      await expect(service.approve(request.id)).rejects.toBeInstanceOf(
        InvalidStateTransitionError,
      );
    });

    it('auto-rejects and reconciles when HCM reports insufficient balance', async () => {
      const request = await service.create(createDto()); // hold 5 of 10
      hcm.adjust(EMP, LOC, -7); // HCM drops to 3 independently
      await expect(service.approve(request.id)).rejects.toBeInstanceOf(
        InsufficientBalanceError,
      );
      const reloaded = await service.findOne(request.id);
      expect(reloaded.status).toBe(TimeOffStatus.REJECTED);
      expect(await available()).toBe(3); // cache corrected, hold released
    });

    it('detects a negative balance when HCM fails to enforce sufficiency', async () => {
      hcm.enforceBalance = false; // defensive: HCM will not reject
      const request = await service.create(createDto()); // hold 5 of 10
      hcm.adjust(EMP, LOC, -7); // HCM silently drops to 3
      const approved = await service.approve(request.id);
      expect(approved.status).toBe(TimeOffStatus.APPROVED);
      expect(hcm.peek(EMP, LOC)).toBe(-2); // HCM went negative
      const events = await balances.listReconciliationEvents({ employeeId: EMP });
      expect(events.map((e) => e.type)).toContain('NEGATIVE_BALANCE');
    });
  });

  describe('reject', () => {
    it('releases the hold and marks the request rejected', async () => {
      const request = await service.create(createDto());
      const rejected = await service.reject(request.id, 'denied');
      expect(rejected.status).toBe(TimeOffStatus.REJECTED);
      expect(await available()).toBe(10); // hold released
      expect(hcm.peek(EMP, LOC)).toBe(10); // HCM untouched
    });
  });

  describe('cancel', () => {
    it('cancels a pending request and releases the hold', async () => {
      const request = await service.create(createDto());
      const cancelled = await service.cancel(request.id);
      expect(cancelled.status).toBe(TimeOffStatus.CANCELLED);
      expect(await available()).toBe(10);
    });

    it('credits HCM back when cancelling an approved request', async () => {
      const request = await service.create(createDto());
      await service.approve(request.id);
      expect(hcm.peek(EMP, LOC)).toBe(5);
      const cancelled = await service.cancel(request.id);
      expect(cancelled.status).toBe(TimeOffStatus.CANCELLED);
      expect(hcm.peek(EMP, LOC)).toBe(10); // credited back
      expect(await available()).toBe(10);
    });

    it('rejects cancelling an already-cancelled request', async () => {
      const request = await service.create(createDto());
      await service.cancel(request.id);
      await expect(service.cancel(request.id)).rejects.toBeInstanceOf(
        InvalidStateTransitionError,
      );
    });
  });

  describe('list / findOne', () => {
    it('finds by id and lists by filter', async () => {
      const r1 = await service.create(createDto());
      await service.reject(r1.id);
      const r2 = await service.create(createDto());

      expect((await service.findOne(r2.id)).id).toBe(r2.id);

      const pending = await service.list({ status: TimeOffStatus.PENDING });
      expect(pending).toHaveLength(1);
      expect(pending[0].id).toBe(r2.id);

      const all = await service.list({ employeeId: EMP });
      expect(all).toHaveLength(2);
    });
  });
});
