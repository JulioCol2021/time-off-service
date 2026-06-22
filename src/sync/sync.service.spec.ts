import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { Balance } from '../balances/balance.entity';
import { ReconciliationEvent } from '../balances/reconciliation-event.entity';
import { BalancesService } from '../balances/balances.service';
import { HCM_CLIENT } from '../hcm/hcm.types';
import { FakeHcmClient } from '../testing/fake-hcm-client';
import { inMemoryTypeOrm } from '../testing/in-memory-db';
import { SyncService } from './sync.service';

describe('SyncService', () => {
  let moduleRef: TestingModule;
  let sync: SyncService;
  let balances: BalancesService;
  let dataSource: DataSource;
  let hcm: FakeHcmClient;

  beforeEach(async () => {
    hcm = new FakeHcmClient();
    moduleRef = await Test.createTestingModule({
      imports: inMemoryTypeOrm([Balance, ReconciliationEvent]),
      providers: [
        BalancesService,
        SyncService,
        { provide: HCM_CLIENT, useValue: hcm },
      ],
    }).compile();
    sync = moduleRef.get(SyncService);
    balances = moduleRef.get(BalancesService);
    dataSource = moduleRef.get(DataSource);
  });

  afterEach(async () => {
    await dataSource.destroy();
    await moduleRef.close();
  });

  describe('refreshOne', () => {
    it('pulls the realtime balance from HCM', async () => {
      hcm.seed('emp-1', 'loc-us', 12);
      const outcome = await sync.refreshOne('emp-1', 'loc-us');
      expect(outcome.balance.hcmBalanceDays).toBe(12);
      expect(outcome.reconciliationTypes).toHaveLength(0);
    });

    it('detects an anniversary credit on a subsequent refresh', async () => {
      hcm.seed('emp-1', 'loc-us', 10);
      await sync.refreshOne('emp-1', 'loc-us');
      hcm.adjust('emp-1', 'loc-us', 5); // anniversary bonus
      const outcome = await sync.refreshOne('emp-1', 'loc-us');
      expect(outcome.balance.hcmBalanceDays).toBe(15);
      expect(outcome.reconciliationTypes).toContain('CREDIT_DETECTED');
    });
  });

  describe('ingestBatch', () => {
    it('reconciles a pushed corpus', async () => {
      const summary = await sync.ingestBatch([
        { employeeId: 'emp-1', locationId: 'loc-us', balanceDays: 10 },
        { employeeId: 'emp-2', locationId: 'loc-eu', balanceDays: 20 },
      ]);
      expect(summary.processed).toBe(2);
      expect(summary.reconciliationEvents).toBe(0);
      expect((await balances.getBalanceOrThrow('emp-2', 'loc-eu')).availableDays).toBe(
        20,
      );
    });

    it('raises reconciliation events when the corpus diverges from cache', async () => {
      await sync.ingestBatch([
        { employeeId: 'emp-1', locationId: 'loc-us', balanceDays: 10 },
      ]);
      const summary = await sync.ingestBatch([
        { employeeId: 'emp-1', locationId: 'loc-us', balanceDays: 4 },
      ]);
      expect(summary.reconciliationEvents).toBeGreaterThanOrEqual(1);
      expect(summary.outcomes[0].reconciliationTypes).toContain('DRIFT_DETECTED');
    });
  });

  describe('pullBatchFromHcm', () => {
    it('pulls the whole corpus from HCM and reconciles it', async () => {
      hcm.seed('emp-1', 'loc-us', 10);
      hcm.seed('emp-2', 'loc-eu', 20);
      const summary = await sync.pullBatchFromHcm();
      expect(summary.processed).toBe(2);
    });
  });
});
