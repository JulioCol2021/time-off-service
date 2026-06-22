import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { inMemoryTypeOrm } from '../testing/in-memory-db';
import { Balance } from './balance.entity';
import { ReconciliationEvent } from './reconciliation-event.entity';
import { BalancesService } from './balances.service';

describe('BalancesService', () => {
  let moduleRef: TestingModule;
  let service: BalancesService;
  let dataSource: DataSource;

  beforeEach(async () => {
    moduleRef = await Test.createTestingModule({
      imports: inMemoryTypeOrm([Balance, ReconciliationEvent]),
      providers: [BalancesService],
    }).compile();
    service = moduleRef.get(BalancesService);
    dataSource = moduleRef.get(DataSource);
  });

  afterEach(async () => {
    await dataSource.destroy();
    await moduleRef.close();
  });

  it('creates a balance lazily', async () => {
    const balance = await service.getOrCreate('emp-1', 'loc-us');
    expect(balance.hcmBalanceDays).toBe(0);
    expect(balance.pendingHoldDays).toBe(0);
    expect(balance.availableDays).toBe(0);
  });

  describe('applyHcmTruth', () => {
    it('seeds without a reconciliation event on the first sync', async () => {
      const { balance, events } = await service.applyHcmTruth(
        'emp-1',
        'loc-us',
        10,
        new Date(),
      );
      expect(balance.hcmBalanceDays).toBe(10);
      expect(events).toHaveLength(0);
    });

    it('detects an independent credit (e.g. work anniversary)', async () => {
      await service.applyHcmTruth('emp-1', 'loc-us', 10, new Date());
      const { balance, events } = await service.applyHcmTruth(
        'emp-1',
        'loc-us',
        15,
        new Date(),
      );
      expect(balance.hcmBalanceDays).toBe(15);
      expect(events.map((e) => e.type)).toContain('CREDIT_DETECTED');
    });

    it('detects downward drift', async () => {
      await service.applyHcmTruth('emp-1', 'loc-us', 10, new Date());
      const { events } = await service.applyHcmTruth(
        'emp-1',
        'loc-us',
        7,
        new Date(),
      );
      expect(events.map((e) => e.type)).toContain('DRIFT_DETECTED');
    });

    it('flags over-commitment when holds exceed the HCM balance', async () => {
      // Seed and place a hold of 8 against 10.
      await service.applyHcmTruth('emp-1', 'loc-us', 10, new Date());
      await dataSource.transaction(async (m) => {
        const balance = await service.getOrCreate('emp-1', 'loc-us', m);
        await service.addHold(balance, 8, m);
      });
      // HCM independently drops to 5 → holds (8) now exceed balance (5).
      const { events } = await service.applyHcmTruth(
        'emp-1',
        'loc-us',
        5,
        new Date(),
      );
      const types = events.map((e) => e.type);
      expect(types).toContain('DRIFT_DETECTED');
      expect(types).toContain('OVER_COMMITTED');
    });

    it('flags a negative balance HCM failed to prevent', async () => {
      const { events } = await service.applyHcmTruth(
        'emp-1',
        'loc-us',
        -3,
        new Date(),
      );
      expect(events.map((e) => e.type)).toContain('NEGATIVE_BALANCE');
    });
  });

  describe('holds', () => {
    it('reserves and releases days', async () => {
      await service.applyHcmTruth('emp-1', 'loc-us', 10, new Date());
      await dataSource.transaction(async (m) => {
        const balance = await service.getOrCreate('emp-1', 'loc-us', m);
        const held = await service.addHold(balance, 3, m);
        expect(held.availableDays).toBe(7);
      });
      await dataSource.transaction(async (m) => {
        const balance = await service.getOrCreate('emp-1', 'loc-us', m);
        const released = await service.releaseHold(balance, 3, m);
        expect(released.availableDays).toBe(10);
      });
    });

    it('never releases below zero', async () => {
      await service.applyHcmTruth('emp-1', 'loc-us', 10, new Date());
      await dataSource.transaction(async (m) => {
        const balance = await service.getOrCreate('emp-1', 'loc-us', m);
        const released = await service.releaseHold(balance, 5, m);
        expect(released.pendingHoldDays).toBe(0);
      });
    });

    it('settles an approved deduction by trusting HCM and clearing the hold', async () => {
      await service.applyHcmTruth('emp-1', 'loc-us', 10, new Date());
      await dataSource.transaction(async (m) => {
        const balance = await service.getOrCreate('emp-1', 'loc-us', m);
        await service.addHold(balance, 2, m);
        const settled = await service.settleApproved(balance, 2, 8, m);
        expect(settled.hcmBalanceDays).toBe(8);
        expect(settled.pendingHoldDays).toBe(0);
        expect(settled.availableDays).toBe(8);
      });
    });
  });

  it('lists reconciliation events filtered by dimensions', async () => {
    await service.applyHcmTruth('emp-1', 'loc-us', 10, new Date());
    await service.applyHcmTruth('emp-1', 'loc-us', 15, new Date());
    await service.applyHcmTruth('emp-2', 'loc-eu', 5, new Date());
    await service.applyHcmTruth('emp-2', 'loc-eu', 2, new Date());

    const forEmp1 = await service.listReconciliationEvents({
      employeeId: 'emp-1',
    });
    expect(forEmp1).toHaveLength(1);
    expect(forEmp1[0].type).toBe('CREDIT_DETECTED');

    const all = await service.listReconciliationEvents({});
    expect(all.length).toBeGreaterThanOrEqual(2);
  });
});
